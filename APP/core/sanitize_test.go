package main

import (
	"strings"
	"testing"
)

func TestSanitizePlatformOwnership(t *testing.T) {
	out, err := sanitize("mixed-port: 9999\nexternal-controller: 0.0.0.0:9090\ntun:\n  enable: true\nproxies: []\nrules: [MATCH,DIRECT]\n")
	if err != nil {
		t.Fatal(err)
	}
	text := string(out)
	for _, blocked := range []string{"mixed-port", "external-controller", "tun:"} {
		if strings.Contains(text, blocked) {
			t.Fatalf("retained %s", blocked)
		}
	}
	if !strings.Contains(text, "find-process-mode: \"off\"") {
		t.Fatal(text)
	}
}

func TestRejectExternalProviderFiles(t *testing.T) {
	_, err := sanitize("proxy-providers:\n  private:\n    type: file\n    path: /data/private\n")
	if err == nil {
		t.Fatal("external path accepted")
	}
}

func TestProviderPathReplaced(t *testing.T) {
	out, err := sanitize("proxy-providers:\n  sample:\n    type: http\n    url: https://example.com/profile\n    path: /private/key\n")
	if err != nil || strings.Contains(string(out), "/private/key") {
		t.Fatalf("%s %v", out, err)
	}
}

func TestInvalidConfig(t *testing.T) {
	for _, s := range []string{"", "[broken", "proxy-providers:\n  sample:\n    type: http\n    url: http://example.com\n"} {
		if _, err := sanitize(s); err == nil {
			t.Fatal("invalid accepted")
		}
	}
}
