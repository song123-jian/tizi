import { spawn, type ChildProcessByStdio } from 'child_process'
import type { Readable, Writable } from 'stream'
import { createLogger } from '../utils/logger'

const logger = createLogger('NetworkEvents')
const restartDelay = 10000

export type WindowsNetworkEventKind = 'address' | 'availability' | 'wlan'

const powershellSource = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$source = @'
using System;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;

public static class WindowsNetworkEventWatch
{
    private const uint WlanAcmSource = 0x00000008;
    private const uint ConnectionStart = 9;
    private const uint ConnectionComplete = 10;
    private const uint ConnectionAttemptFailed = 11;
    private const uint InterfaceArrival = 13;
    private const uint InterfaceRemoval = 14;
    private const uint NetworkUnavailable = 18;
    private const uint NetworkAvailable = 19;
    private const uint Disconnecting = 20;
    private const uint Disconnected = 21;
    private const uint OperationalStateChanged = 27;
    private static readonly uint[] RelevantNotifications = new uint[] {
        ConnectionStart,
        ConnectionComplete,
        ConnectionAttemptFailed,
        InterfaceArrival,
        InterfaceRemoval,
        NetworkUnavailable,
        NetworkAvailable,
        Disconnecting,
        Disconnected,
        OperationalStateChanged
    };

    [StructLayout(LayoutKind.Sequential)]
    private struct NotificationData
    {
        public uint NotificationSource;
        public uint NotificationCode;
        public Guid InterfaceGuid;
        public uint DataSize;
        public IntPtr Data;
    }

    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    private delegate void NotificationCallback(IntPtr data, IntPtr context);

    [DllImport("wlanapi.dll")]
    private static extern uint WlanOpenHandle(uint clientVersion, IntPtr reserved, out uint negotiatedVersion, out IntPtr clientHandle);

    [DllImport("wlanapi.dll")]
    private static extern uint WlanRegisterNotification(IntPtr clientHandle, uint notificationSource, [MarshalAs(UnmanagedType.Bool)] bool ignoreDuplicate, NotificationCallback callback, IntPtr callbackContext, IntPtr reserved, out uint previousSource);

    [DllImport("wlanapi.dll")]
    private static extern uint WlanCloseHandle(IntPtr clientHandle, IntPtr reserved);

    private static readonly NotificationCallback Callback = OnWlanNotification;

    private static void Signal(string kind)
    {
        try { Console.WriteLine(kind); }
        catch { }
    }

    private static void OnAddressChanged(object sender, EventArgs args) { Signal("ADDRESS"); }
    private static void OnAvailabilityChanged(object sender, NetworkAvailabilityEventArgs args) { Signal("AVAILABILITY"); }

    private static void OnWlanNotification(IntPtr data, IntPtr context)
    {
        try
        {
            if (data == IntPtr.Zero) return;
            NotificationData notification = (NotificationData)Marshal.PtrToStructure(data, typeof(NotificationData));
            if (notification.NotificationSource != WlanAcmSource) return;
            for (int i = 0; i < RelevantNotifications.Length; i++)
            {
                if (notification.NotificationCode == RelevantNotifications[i])
                {
                    Signal("WLAN");
                    return;
                }
            }
        }
        catch { }
    }

    public static void Run()
    {
        NetworkChange.NetworkAddressChanged += OnAddressChanged;
        NetworkChange.NetworkAvailabilityChanged += OnAvailabilityChanged;

        uint negotiatedVersion;
        uint previousSource;
        IntPtr clientHandle;
        uint openStatus = WlanOpenHandle(2, IntPtr.Zero, out negotiatedVersion, out clientHandle);
        uint registrationStatus = openStatus == 0
            ? WlanRegisterNotification(clientHandle, WlanAcmSource, true, Callback, IntPtr.Zero, IntPtr.Zero, out previousSource)
            : openStatus;

        Console.WriteLine(registrationStatus == 0 ? "READY" : "READY_PARTIAL:" + registrationStatus.ToString());
        Console.ReadLine();

        NetworkChange.NetworkAddressChanged -= OnAddressChanged;
        NetworkChange.NetworkAvailabilityChanged -= OnAvailabilityChanged;
        if (openStatus == 0) WlanCloseHandle(clientHandle, IntPtr.Zero);
    }
}
'@
Add-Type -TypeDefinition $source
[WindowsNetworkEventWatch]::Run()
`

export function buildPowerShellArguments(): string[] {
  const encodedCommand = Buffer.from(powershellSource, 'utf16le').toString('base64')
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand]
}

let generation = 0
let currentProcess: ChildProcessByStdio<Writable, Readable, Readable> | undefined
let restartTimer: NodeJS.Timeout | undefined
let watching = false

export function startWindowsNetworkEvents(
  onChange: (kind: WindowsNetworkEventKind) => void
): () => void {
  stopWindowsNetworkEvents()
  if (process.platform !== 'win32') return () => {}

  watching = true
  const ownGeneration = ++generation

  const scheduleRestart = (): void => {
    if (!watching || ownGeneration !== generation || restartTimer) return
    restartTimer = setTimeout(() => {
      restartTimer = undefined
      launch()
    }, restartDelay)
    restartTimer.unref()
  }

  const launch = (): void => {
    if (!watching || ownGeneration !== generation) return

    let child: ChildProcessByStdio<Writable, Readable, Readable>
    try {
      child = spawn('powershell.exe', buildPowerShellArguments(), {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      })
    } catch (error) {
      logger.warn('Failed to start the Windows network event watcher', error)
      scheduleRestart()
      return
    }

    currentProcess = child
    child.stderr.resume()
    let lineBuffer = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      lineBuffer = (lineBuffer + chunk).slice(-1024)
      let lineEnd = lineBuffer.indexOf('\n')
      while (lineEnd >= 0) {
        const line = lineBuffer.slice(0, lineEnd).trim()
        lineBuffer = lineBuffer.slice(lineEnd + 1)
        if (line === 'ADDRESS') onChange('address')
        else if (line === 'AVAILABILITY') onChange('availability')
        else if (line === 'WLAN') onChange('wlan')
        else if (line.startsWith('READY_PARTIAL:')) {
          logger.warn(`The Windows WLAN watcher is unavailable (${line.slice(14)})`)
        }
        lineEnd = lineBuffer.indexOf('\n')
      }
    })
    child.once('error', (error) => {
      logger.warn('The Windows network event watcher stopped unexpectedly', error)
      scheduleRestart()
    })
    child.once('exit', (code) => {
      if (currentProcess === child) currentProcess = undefined
      if (watching && ownGeneration === generation) {
        logger.warn(`The Windows network event watcher exited (${code ?? 'unknown'})`)
        scheduleRestart()
      }
    })
  }

  launch()
  return () => {
    if (ownGeneration === generation) stopWindowsNetworkEvents()
  }
}

export function stopWindowsNetworkEvents(): void {
  watching = false
  generation++
  if (restartTimer) clearTimeout(restartTimer)
  restartTimer = undefined

  const child = currentProcess
  currentProcess = undefined
  if (!child) return

  child.stdin.end()
  const stopTimer = setTimeout(() => child.kill(), 1500)
  stopTimer.unref()
}
