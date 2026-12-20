//go:build android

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
