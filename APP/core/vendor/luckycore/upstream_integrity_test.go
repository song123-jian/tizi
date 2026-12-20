package luckycore

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestPinnedTransportSourceIntegrity(t *testing.T) {
	type entry struct {
		Path   string
		Bytes  int
		SHA256 string
	}
	var manifest struct {
		Module        string
		Version       string
		OriginalFiles []entry
		Patches       []entry
	}
	root := filepath.Join("third_party", "sing-quic")
	data, err := os.ReadFile(filepath.Join(root, "UPSTREAM_MANIFEST.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err = json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	if manifest.Module != "github.com/metacubex/sing-quic" || manifest.Version != "v0.0.0-20260904234848-1c242664697a" || len(manifest.OriginalFiles) != 32 || len(manifest.Patches) != 1 || manifest.Patches[0].Path != "hysteria2/client.go" {
		t.Fatal("unexpected transport source manifest")
	}
	originalBytes := 0
	seen := make(map[string]bool)
	for _, original := range manifest.OriginalFiles {
		if !filepath.IsLocal(filepath.FromSlash(original.Path)) || seen[original.Path] {
			t.Fatalf("invalid/duplicate source path %q", original.Path)
		}
		seen[original.Path] = true
		originalBytes += original.Bytes
		expected := original
		if original.Path == manifest.Patches[0].Path {
			expected = manifest.Patches[0]
		}
		data, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(original.Path)))
		if err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(data)
		if len(data) != expected.Bytes || hex.EncodeToString(sum[:]) != expected.SHA256 {
			t.Errorf("controlled source drift: %s", original.Path)
		}
	}
	if originalBytes != 120212 {
		t.Fatalf("original byte count=%d, want 120212", originalBytes)
	}
}
