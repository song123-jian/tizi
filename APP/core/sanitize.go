package main

import (
	"crypto/sha256"
	"fmt"
	"net/url"
	"strings"

	"gopkg.in/yaml.v3"
)

// Only subscription data enters the core. Android owns all listeners and file paths.
func sanitize(text string) ([]byte, error) {
	if len(text) == 0 || len(text) > 8*1024*1024 {
		return nil, fmt.Errorf("配置为空或超过 8 MB")
	}
	var input map[string]any
	if err := yaml.Unmarshal([]byte(text), &input); err != nil {
		return nil, fmt.Errorf("YAML 格式无效")
	}
	output := map[string]any{
		"mode": "rule", "log-level": "warning", "ipv6": false,
		"allow-lan": false, "bind-address": "127.0.0.1", "find-process-mode": "off",
		"profile": map[string]any{"store-selected": false, "store-fake-ip": false},
		"dns": map[string]any{"enable": true, "enhanced-mode": "redir-host", "ipv6": false,
			"nameserver": []string{"system"}, "default-nameserver": []string{"1.1.1.1", "223.5.5.5"}},
	}
	for _, key := range []string{"proxies", "proxy-groups", "rules", "hosts", "proxy-providers", "rule-providers"} {
		if v, ok := input[key]; ok {
			output[key] = v
		}
	}
	for _, key := range []string{"proxy-providers", "rule-providers"} {
		providers, _ := output[key].(map[string]any)
		for name, v := range providers {
			p, ok := v.(map[string]any)
			if !ok {
				return nil, fmt.Errorf("供应商定义无效")
			}
			kind, _ := p["type"].(string)
			if kind != "http" && kind != "inline" {
				return nil, fmt.Errorf("供应商仅支持 HTTPS 或内嵌数据")
			}
			if kind == "http" {
				u, err := url.Parse(fmt.Sprint(p["url"]))
				if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
					return nil, fmt.Errorf("供应商需要有效 HTTPS 地址")
				}
			}
			if key == "proxy-providers" {
				p["health-check"] = map[string]any{"enable": false}
			}
			sum := sha256.Sum256([]byte(key + name))
			p["path"] = fmt.Sprintf("providers/%x.yaml", sum[:12])
		}
	}
	// Provider health checks must not become an import-time side effect.
	if proxies, ok := output["proxies"].([]any); ok {
		for _, v := range proxies {
			if p, ok := v.(map[string]any); ok {
				for _, key := range []string{"private-key-path", "certificate-path"} {
					if _, exists := p[key]; exists {
						return nil, fmt.Errorf("节点不允许引用外部证书文件")
					}
				}
			}
		}
	}
	if rules, ok := output["rules"].([]any); ok {
		for _, r := range rules {
			if strings.HasPrefix(strings.ToUpper(fmt.Sprint(r)), "SCRIPT,") {
				return nil, fmt.Errorf("不支持脚本规则")
			}
		}
	}
	return yaml.Marshal(output)
}
