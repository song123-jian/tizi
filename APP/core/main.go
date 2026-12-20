package main

/*
#include "bridge.h"
*/
import "C"

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/metacubex/mihomo/adapter/outbound"
	"github.com/metacubex/mihomo/adapter/outboundgroup"
	"github.com/metacubex/mihomo/common/utils"
	"github.com/metacubex/mihomo/component/dialer"
	"github.com/metacubex/mihomo/component/process"
	"github.com/metacubex/mihomo/component/resolver"
	"github.com/metacubex/mihomo/config"
	K "github.com/metacubex/mihomo/constant"
	"github.com/metacubex/mihomo/dns"
	"github.com/metacubex/mihomo/hub/executor"
	"github.com/metacubex/mihomo/listener"
	LC "github.com/metacubex/mihomo/listener/config"
	"github.com/metacubex/mihomo/tunnel"
	"github.com/metacubex/mihomo/tunnel/statistic"
)

var mu sync.RWMutex
var running bool
var engine = "mihomo"

func response(value any, err error) *C.char {
	if err != nil {
		value = map[string]any{"ok": false, "error": err.Error()}
	}
	b, e := json.Marshal(value)
	if e != nil {
		b = []byte(`{"ok":false,"error":"Serialization failed"}`)
	}
	return C.CString(string(b))
}

func prepare(text, home string, fd int) (*config.Config, error) {
	normalized, err := sanitize(text)
	if err != nil {
		return nil, err
	}
	K.SetHomeDir(home)
	K.SetConfig(filepath.Join(home, "runtime.yaml"))
	if err := os.MkdirAll(home, 0700); err != nil {
		return nil, err
	}
	cfg, err := config.Parse(normalized)
	if err != nil {
		return nil, fmt.Errorf("配置校验失败，请检查节点、分组和规则")
	}
	cfg.General.FindProcessMode = process.FindProcessOff
	cfg.General.Tun = LC.Tun{}
	if fd > 0 {
		cfg.General.Tun = LC.Tun{
			Enable: true, Stack: K.TunGvisor, MTU: 1500, FileDescriptor: fd,
			Inet4Address: []netip.Prefix{netip.MustParsePrefix("172.19.0.1/30")},
			DNSHijack:    []string{"any:53"},
		}
	}
	return cfg, nil
}

//export LuckyCall
func LuckyCall(op C.int, data *C.char, size C.int) (result *C.char) {
	defer func() {
		if recover() != nil {
			result = response(nil, errors.New("内核请求失败"))
		}
	}()
	text := string(C.GoBytes(unsafe.Pointer(data), size))
	var p struct {
		Config string   `json:"config"`
		Home   string   `json:"home"`
		FD     int      `json:"fd"`
		Name   string   `json:"name"`
		Group  string   `json:"group"`
		URL    string   `json:"url"`
		DNS    []string `json:"dns"`
		Engine string   `json:"engine"`
		Mode   string   `json:"mode"`
	}
	if err := json.Unmarshal([]byte(text), &p); err != nil {
		return response(nil, err)
	}
	// Readers hold the configuration alive until their request completes.
	if op == 3 || op == 4 || op == 6 {
		mu.RLock()
		defer mu.RUnlock()
	} else {
		mu.Lock()
		defer mu.Unlock()
	}
	switch int(op) {
	case 0: // Validate and return a safe, normalized subscription.
		safe, err := sanitize(p.Config)
		if err != nil {
			return response(nil, err)
		}
		cfg, err := prepare(string(safe), p.Home, 0)
		if err != nil {
			return response(nil, err)
		}
		var names []string
		for name := range cfg.Proxies {
			names = append(names, name)
		}
		return response(map[string]any{"ok": true, "config": string(safe), "nodes": names}, nil)
	case 1:
		if running {
			return response(nil, errors.New("VPN 已经运行"))
		}
		engine = p.Engine
		if engine != "luckycore" {
			engine = "mihomo"
		}
		outbound.LuckyCompatibility.Store(engine == "luckycore")
		cfg, err := prepare(p.Config, p.Home, p.FD)
		if err != nil {
			return response(nil, err)
		}
		if p.Mode != "" {
			mode, ok := tunnel.ModeMapping[p.Mode]
			if !ok {
				return response(nil, errors.New("不支持的分流模式"))
			}
			cfg.General.Mode = mode
		}
		dialer.DefaultSocketHook = func(network, address string, raw syscall.RawConn) error {
			var failure error
			err := raw.Control(func(fd uintptr) {
				if C.lucky_protect(C.int(fd)) == 0 {
					failure = errors.New("Android socket protection failed")
				}
			})
			if err != nil {
				return err
			}
			return failure
		}
		dns.UpdateSystemDNS(dnsEndpoints(p.DNS))
		listener.LastTunConf = LC.Tun{}
		statistic.DefaultManager.ResetStatistic()
		executor.ApplyConfig(cfg, true)
		if !listener.GetTunConf().Enable {
			executor.Shutdown()
			dialer.DefaultSocketHook = nil
			return response(nil, errors.New("TUN 监听器启动失败"))
		}
		running = true
		return response(map[string]any{"ok": true}, nil)
	case 2:
		executor.Shutdown()
		listener.LastTunConf = LC.Tun{}
		statistic.DefaultManager.Range(func(t statistic.Tracker) bool { _ = t.Close(); return true })
		running = false
		dialer.DefaultSocketHook = nil
		return response(map[string]any{"ok": true}, nil)
	case 3:
		up, down := statistic.DefaultManager.Now()
		tu, td := statistic.DefaultManager.Total()
		count := 0
		statistic.DefaultManager.Range(func(t statistic.Tracker) bool { count++; return true })
		return response(map[string]any{"ok": true, "running": running, "engine": engine, "mode": tunnel.Mode().String(), "luckyClientsCreated": outbound.LuckyClientsCreated.Load(), "upload": up, "download": down, "uploadTotal": tu, "downloadTotal": td, "connections": count}, nil)
	case 4:
		return response(map[string]any{"ok": true, "proxies": tunnel.Proxies()}, nil)
	case 5:
		proxy, ok := tunnel.Proxies()[p.Group]
		if !ok {
			return response(nil, errors.New("分组不存在"))
		}
		group, ok := proxy.Adapter().(outboundgroup.SelectAble)
		if !ok {
			return response(nil, errors.New("该分组不能手动选择"))
		}
		err := group.Set(p.Name)
		return response(map[string]any{"ok": err == nil}, err)
	case 6:
		proxy, ok := tunnel.Proxies()[p.Name]
		if !ok {
			return response(nil, errors.New("节点不存在"))
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		expected, _ := utils.NewUnsignedRanges[uint16]("200-399")
		delay, err := proxy.URLTest(ctx, p.URL, expected)
		if err != nil {
			return response(nil, errors.New("节点测试超时或不可用"))
		}
		return response(map[string]any{"ok": true, "delay": delay}, nil)
	case 7:
		dns.UpdateSystemDNS(dnsEndpoints(p.DNS))
		resolver.ResetConnection()
		return response(map[string]any{"ok": true}, nil)
	case 8:
		if running {
			return response(nil, errors.New("连接期间不能替换订阅"))
		}
		cfg, err := prepare(p.Config, p.Home, 0)
		if err != nil {
			return response(nil, err)
		}
		if p.Mode != "" {
			mode, ok := tunnel.ModeMapping[p.Mode]
			if !ok {
				return response(nil, errors.New("不支持的分流模式"))
			}
			cfg.General.Mode = mode
		}
		dns.UpdateSystemDNS(dnsEndpoints([]string{"1.1.1.1", "223.5.5.5"}))
		executor.ApplyConfig(cfg, true)
		return response(map[string]any{"ok": true, "proxies": tunnel.Proxies()}, nil)
	case 9:
		mode, ok := tunnel.ModeMapping[p.Mode]
		if !ok {
			return response(nil, errors.New("不支持的分流模式"))
		}
		tunnel.SetMode(mode)
		return response(map[string]any{"ok": true, "mode": tunnel.Mode().String()}, nil)
	}
	return response(nil, errors.New("不支持的请求"))
}

func main() {}
