"""Run a bounded emulator acceptance command with an owned loopback fixture."""
from pathlib import Path
import argparse
import json
import os
import re
import shlex
import subprocess
import time
import urllib.request

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--class-name', default='com.lucky.accelerator.LuckyAcceptanceTest')
parser.add_argument('--label', required=True)
parser.add_argument('--detached', action='store_true', help='Keep device instrumentation alive across ADB reconnects')
parser.add_argument('--serial', default='emulator-5554', help='Isolated emulator serial')
args = parser.parse_args()
if not re.fullmatch(r'emulator-[0-9]+|127\.0\.0\.1:[0-9]+', args.serial):
    parser.error('Acceptance is restricted to an emulator serial')
if not re.fullmatch(r'[A-Za-z0-9_-]+', args.label):
    parser.error('Label must contain only letters, digits, underscores and hyphens')
adb = Path(os.environ['LOCALAPPDATA']) / 'Android/Sdk/platform-tools/adb.exe'
evidence = root / 'evidence'


def device(command, timeout=10):
    return subprocess.run([str(adb), '-s', args.serial, 'shell', command],
                          capture_output=True, timeout=timeout)


def detached(log_path):
    directory = f'/data/local/tmp/lucky-acceptance-{args.label}'
    created = device(f'mkdir {shlex.quote(directory)}')
    if created.returncode:
        raise RuntimeError(f'Device evidence directory unavailable: {created.stderr.decode(errors="replace")}')
    script = root / 'evidence' / f'device-{args.label}.sh'
    command = ('am instrument -w -e class ' + shlex.quote(args.class_name) +
               ' com.lucky.accelerator.candidate.test/androidx.test.runner.AndroidJUnitRunner')
    with script.open('x', encoding='utf-8', newline='\n') as stream:
        stream.write(f'#!/system/bin/sh\n{command} >{directory}/output.log 2>&1\n'
                     f'echo $? >{directory}/exit-code.tmp\nmv {directory}/exit-code.tmp {directory}/exit-code\n')
    subprocess.run([str(adb), '-s', args.serial, 'push', str(script), directory + '/run.sh'], check=True, timeout=15)
    launched = device(f'nohup sh {directory}/run.sh >{directory}/launcher.log 2>&1 </dev/null & echo launched')
    if launched.returncode:
        raise RuntimeError('Unable to launch detached instrumentation')
    deadline = time.monotonic() + 900
    while time.monotonic() < deadline:
        try:
            state = device(f'cat {directory}/exit-code', timeout=5)
            if state.returncode == 0 and state.stdout.strip().isdigit():
                output = device(f'cat {directory}/output.log', timeout=15)
                if output.returncode:
                    raise RuntimeError('Unable to read completed device result')
                with log_path.open('xb') as stream:
                    stream.write(output.stdout)
                return subprocess.CompletedProcess(command, int(state.stdout.strip()))
        except subprocess.TimeoutExpired:
            pass
        time.sleep(2)
    raise TimeoutError(f'Detached instrumentation did not finish. Device evidence retained in {directory}')


with (evidence / f'fixture-{args.label}.log').open('xb') as server_log:
    fixture = subprocess.Popen([str(evidence / 'network-fixture.exe')], cwd=root,
                               stdout=server_log, stderr=subprocess.STDOUT,
                               creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        for _ in range(50):
            if fixture.poll() is not None:
                raise RuntimeError('Owned fixture exited before readiness')
            try:
                with urllib.request.urlopen('http://127.0.0.1:18080/', timeout=1) as response:
                    if response.read() == b'lucky-fixture-ready':
                        break
            except OSError:
                time.sleep(.1)
        else:
            raise TimeoutError('Fixture not ready')
        log_path = evidence / f'acceptance-{args.label}.log'
        if log_path.exists():
            raise FileExistsError(log_path)
        if args.detached:
            result = detached(log_path)
        else:
            with log_path.open('xb') as log:
                result = subprocess.run([str(adb), '-s', args.serial, 'shell', 'am', 'instrument', '-w',
                                         '-e', 'class', args.class_name,
                                         'com.lucky.accelerator.candidate.test/androidx.test.runner.AndroidJUnitRunner'],
                                        stdout=log, stderr=subprocess.STDOUT, timeout=900)
        output = (evidence / f'acceptance-{args.label}.log').read_text('utf-8', errors='replace')
        print(output)
        if fixture.poll() is not None:
            raise RuntimeError(f'Owned fixture exited with {fixture.returncode}, see fixture log')
        with urllib.request.urlopen('http://127.0.0.1:18080/metrics', timeout=2) as response:
            metrics = json.load(response)
        (evidence / f'metrics-{args.label}.json').write_text(json.dumps(metrics, indent=2) + '\n', encoding='utf-8')
        if result.returncode or 'FAILURES!!!' in output or 'OK (' not in output:
            raise SystemExit('Acceptance failed, see retained evidence')
        print(f'Fixture metrics {metrics}')
    finally:
        if fixture.poll() is None:
            fixture.terminate()
        fixture.wait(timeout=10)
        print(f'Owned fixture stopped with exit {fixture.returncode}')
