using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using Microsoft.Win32;

// The privileged process runs a fixed TUN-to-loopback relay. Profiles, rules,
// downloads and the controller stay in the interactive user's normal process.
sealed class LuckyNetwork : ServiceBase
{
    const string NameId = "LuckyBoostNetwork";
    const string Pipe = "LuckyBoost.Network.v1";
    const string Adapter = "LuckyBoost";
    const string Pin = "275D3061F18519A2D29C72169DA8BF768DC9681BBB6F891432D0B3673B9C922C";
    static readonly string Folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), NameId);
    static readonly string Core = Path.Combine(Folder, "LuckyTun.exe");
    static readonly string Host = Path.Combine(Folder, "LuckyNetwork.exe");
    static readonly string OwnerFile = Path.Combine(Folder, "owner.sid");
    static readonly TimeSpan Timeout = TimeSpan.FromSeconds(10);
    static readonly SecurityIdentifier SystemSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
    static readonly SecurityIdentifier Admins = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
    readonly object gate = new object();
    volatile bool quitting;
    Process relay;
    IntPtr job;

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr handle, int infoClass, IntPtr info, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr handle, IntPtr process);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION in the x64 service. Windows also
    // closes the job when the service process exits unexpectedly.
    void AttachRelay()
    {
        job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Win32Exception();
        const int size = 144;
        IntPtr info = Marshal.AllocHGlobal(size);
        try {
            Marshal.Copy(new byte[size], 0, info, size);
            Marshal.WriteInt32(info, 16, 0x2000); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if (!SetInformationJobObject(job, 9, info, size) || !AssignProcessToJobObject(job, relay.Handle))
                throw new Win32Exception();
        } finally { Marshal.FreeHGlobal(info); }
    }
    NamedPipeServerStream active;

    [DllImport("iphlpapi.dll")]
    static extern uint GetBestInterface(uint destination, out uint index);

    static NetworkInterface Outbound()
    {
        uint index;
        if (GetBestInterface(BitConverter.ToUInt32(IPAddress.Parse("203.0.113.77").GetAddressBytes(), 0), out index) != 0) return null;
        return NetworkInterface.GetAllNetworkInterfaces().FirstOrDefault(n =>
            n.OperationalStatus == OperationalStatus.Up && n.Supports(NetworkInterfaceComponent.IPv4) &&
            n.GetIPProperties().GetIPv4Properties().Index == index);
    }

    static void VerifyCore(string path)
    {
        using (var file = File.OpenRead(path))
        using (var sha = SHA256.Create())
            if (BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "") != Pin)
                throw new InvalidDataException("Core checksum mismatch");
    }

    static void ServiceCommand(string arguments)
    {
        var info = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "sc.exe"), arguments);
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        using (var p = Process.Start(info)) {
            if (!p.WaitForExit(10000) || p.ExitCode != 0) throw new InvalidOperationException("Service registration failed");
        }
    }

    static void Configure(bool install, SecurityIdentifier owner)
    {
        if (!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator))
            throw new UnauthorizedAccessException();
        var source = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "mihomo.exe");
        if (install) VerifyCore(source);
        if (Directory.Exists(Folder)) {
            var dir = new DirectoryInfo(Folder);
            var access = dir.GetAccessControl();
            if ((dir.Attributes & FileAttributes.ReparsePoint) != 0 || !access.GetOwner(typeof(SecurityIdentifier)).Equals(Admins) ||
                !access.AreAccessRulesProtected || access.GetAccessRules(true, true, typeof(SecurityIdentifier)).Cast<FileSystemAccessRule>().Any(rule =>
                    rule.AccessControlType == AccessControlType.Allow && !rule.IdentityReference.Equals(SystemSid) && !rule.IdentityReference.Equals(Admins)) ||
                dir.EnumerateFileSystemInfos().Any(entry => (entry.Attributes & FileAttributes.ReparsePoint) != 0))
                throw new UnauthorizedAccessException();
        }
        var service = ServiceController.GetServices().FirstOrDefault(s => s.ServiceName == NameId);
        if (service != null) {
            using (service) {
                var image = Registry.GetValue(@"HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services\" + NameId, "ImagePath", "") as string;
                if (!String.Equals(image, "\"" + Host + "\" service", StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException();
                if (service.Status != ServiceControllerStatus.Stopped) {
                    service.Stop();
                    service.WaitForStatus(ServiceControllerStatus.Stopped, Timeout);
                }
            }
        }
        if (!install) {
            if (service != null) ServiceCommand("delete " + NameId);
            foreach (string f in new [] { Host, Core, OwnerFile, Path.Combine(Folder,"cache.db"), Path.Combine(Folder,"config.yaml") }) File.Delete(f);
            if (Directory.Exists(Folder) && !Directory.EnumerateFileSystemEntries(Folder).Any()) Directory.Delete(Folder);
            return;
        }
        if (!Directory.Exists(Folder)) {
            var security = new DirectorySecurity();
            security.SetAccessRuleProtection(true, false);
            security.SetOwner(Admins);
            foreach (var sid in new [] { SystemSid, Admins })
                security.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            Directory.CreateDirectory(Folder, security);
        }
        File.Copy(typeof(LuckyNetwork).Assembly.Location, Host, true);
        File.Copy(source, Core, true);
        VerifyCore(Core);
        File.WriteAllText(OwnerFile, owner.Value);
        if (service == null) ServiceCommand("create " + NameId + " binPath= \"\\\"" + Host + "\\\" service\" start= auto DisplayName= \"好运加速器网络服务\"");
        using (var installed = new ServiceController(NameId)) {
            installed.Start();
            installed.WaitForStatus(ServiceControllerStatus.Running, Timeout);
        }
    }

    public static int Main(string[] args)
    {
        try {
            if (args.Length == 1 && args[0] == "service") {
                Run(new LuckyNetwork { ServiceName = NameId, CanShutdown = true });
                return 0;
            }
            if (args.Length == 1 && args[0] == "verify") {
                VerifyCore(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "mihomo.exe"));
                Console.WriteLine(Configuration(17891, "mixed", 1500, false));
                return 0;
            }
            if (args.Length == 0 || (args[0] != "install" && args[0] != "uninstall")) return 2;
            if (args.Length == 1) {
                var info = new ProcessStartInfo(typeof(LuckyNetwork).Assembly.Location, args[0] + " " + WindowsIdentity.GetCurrent().User.Value);
                info.Verb = "runas";
                info.UseShellExecute = true;
                info.WindowStyle = ProcessWindowStyle.Hidden;
                using (var elevated = Process.Start(info)) {
                    elevated.WaitForExit();
                    return elevated.ExitCode;
                }
            }
            if (args.Length != 2) return 2;
            Configure(args[0] == "install", new SecurityIdentifier(args[1]));
            return 0;
        } catch (Win32Exception ex) { return ex.NativeErrorCode == 1223 ? 1223 : 3; }
        catch (Exception ex) { Console.Error.WriteLine(ex.GetType().Name); return 4; }
    }

    static string Configuration(int port, string stack, int mtu, bool strict)
    {
        if (port < 1024 || port > 65535 || mtu < 1280 || mtu > 9000 ||
            (stack != "mixed" && stack != "system" && stack != "gvisor")) throw new ArgumentException();
        return "mode: rule\nlog-level: warning\nipv6: true\n" +
            "proxies:\n  - {name: Engine, type: socks5, server: 127.0.0.1, port: " + port + ", udp: true}\n" +
            "rules: [ 'MATCH,Engine' ]\n" +
            "dns:\n  enable: true\n  enhanced-mode: fake-ip\n  nameserver: ['https://1.1.1.1/dns-query#Engine', 'https://8.8.8.8/dns-query#Engine']\n" +
            "tun:\n  enable: true\n  device: " + Adapter + "\n  auto-route: true\n  auto-detect-interface: true\n" +
            "  stack: " + stack + "\n  mtu: " + mtu + "\n  strict-route: " + (strict ? "true" : "false") + "\n  dns-hijack: ['any:53']\n";
    }

    void StopRelay()
    {
        lock (gate) {
            if (job != IntPtr.Zero) { CloseHandle(job); job = IntPtr.Zero; }
            if (relay == null) return;
            if (!relay.HasExited) {
                try { relay.Kill(); } catch (InvalidOperationException) { if (!relay.HasExited) throw; }
                if (!relay.WaitForExit(4000)) throw new InvalidOperationException();
            }
            relay.Dispose();
            relay = null;
        }
    }

    void Launch(string request)
    {
        var parts = request.Split(' ');
        if (parts.Length != 5 || parts[0] != "START") throw new ArgumentException();
        var config = Configuration(int.Parse(parts[1]), parts[2], int.Parse(parts[3]), parts[4] == "1");
        lock (gate) {
            if (quitting || relay != null) throw new InvalidOperationException();
            VerifyCore(Core);
            var info = new ProcessStartInfo(Core, "-d \"" + Folder + "\" -config " + Convert.ToBase64String(Encoding.UTF8.GetBytes(config)));
            info.WorkingDirectory = Folder;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            foreach (string key in info.EnvironmentVariables.Keys.Cast<string>().ToArray())
                if (key.StartsWith("CLASH_", StringComparison.OrdinalIgnoreCase)) info.EnvironmentVariables.Remove(key);
            relay = Process.Start(info);
            AttachRelay();
        }
        for (int i = 0; i < 100; ++i) {
            if (quitting || relay == null || relay.HasExited) break;
            var nic = Outbound();
            if (nic != null && nic.Name == Adapter && nic.GetIPProperties().UnicastAddresses.Count > 0) return;
            Thread.Sleep(50);
        }
        throw new InvalidOperationException("No TUN route");
    }

    static string ReadLine(StreamReader reader)
    {
        var line = new StringBuilder();
        while (line.Length < 100) {
            int c = reader.Read();
            if (c == -1) throw new EndOfStreamException();
            if (c == '\n') return line.ToString();
            line.Append((char)c);
        }
        throw new InvalidDataException();
    }

    void Session(NamedPipeServerStream pipe)
    {
        using (var reader = new StreamReader(pipe, Encoding.ASCII, false, 256, true))
        using (var writer = new StreamWriter(pipe, Encoding.ASCII, 256, true) { AutoFlush = true, NewLine = "\n" }) {
            string request = ReadLine(reader);
            if (request == "STATUS") { writer.WriteLine("READY"); return; }
            if (request != "OPEN") return;
            var nic = Outbound();
            if (nic == null || nic.Name == Adapter) return;
            writer.WriteLine("BIND " + Convert.ToBase64String(Encoding.UTF8.GetBytes(nic.Name)));
            Launch(ReadLine(reader));
            writer.WriteLine("ACTIVE");
            while (!quitting) {
                request = ReadLine(reader);
                if (request == "STOP") {
                    StopRelay();
                    writer.WriteLine("STOPPED");
                    return;
                }
                if (request != "CHECK" || relay == null || relay.HasExited) return;
                var route = Outbound();
                writer.WriteLine(route != null && route.Name == Adapter ? "ACTIVE" : "LOST");
            }
        }
    }

    void Listen(object unused)
    {
        var acl = new PipeSecurity();
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null), PipeAccessRights.FullControl, AccessControlType.Deny));
        acl.AddAccessRule(new PipeAccessRule(SystemSid, PipeAccessRights.FullControl, AccessControlType.Allow));
        acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(File.ReadAllText(OwnerFile)), PipeAccessRights.ReadWrite | PipeAccessRights.Synchronize, AccessControlType.Allow));
        while (!quitting) {
            try {
                using (var pipe = new NamedPipeServerStream(Pipe, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 4096, 4096, acl)) {
                    active = pipe;
                    if (quitting) break;
                    pipe.WaitForConnection();
                    Session(pipe);
                }
            } catch (Exception) { if (!quitting) Thread.Sleep(50); }
            finally { active = null; StopRelay(); }
        }
    }

    protected override void OnStart(string[] args) { ThreadPool.QueueUserWorkItem(Listen); }
    protected override void OnStop() { quitting = true; if (active != null) active.Dispose(); StopRelay(); }
    protected override void OnShutdown() { OnStop(); }
}
