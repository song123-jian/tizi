"""Apply the Android FD ownership patch only to the isolated pinned core tree."""
from pathlib import Path


def apply(root: Path):
    directory = root / 'core/vendor/mihomo/listener/sing_tun'
    source = directory / 'server_notwindows.go'
    text = source.read_text(encoding='utf-8')
    before = '//go:build !windows\n'
    after = '//go:build !windows && !android\n'
    if text.startswith(before):
        source.write_text(text.replace(before, after, 1), encoding='utf-8', newline='\n')
    elif not text.startswith(after):
        raise RuntimeError('Pinned TUN entry changed, review the Android patch')
    target = directory / 'server_lucky_android.go'
    candidate = '''//go:build android

package sing_tun

import (
    tun "github.com/metacubex/sing-tun"
    "golang.org/x/sys/unix"
)

// Android retains the original descriptor. Duplicate only at the ownership transfer.
func tunNew(options tun.Options) (tun.Tun, error) {
    fd, err := unix.Dup(options.FileDescriptor)
    if err != nil { return nil, err }
    options.FileDescriptor = fd
    device, err := tun.New(options)
    if err != nil { _ = unix.Close(fd) }
    return device, err
}
'''
    if target.exists() and target.read_text(encoding='utf-8') != candidate:
        raise RuntimeError('Android FD patch has concurrent changes')
    if not target.exists():
        with target.open('x', encoding='utf-8', newline='\n') as stream:
            stream.write(candidate)


if __name__ == '__main__':
    apply(Path(__file__).resolve().parents[1])
