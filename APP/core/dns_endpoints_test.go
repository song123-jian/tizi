package main

import (
	"reflect"
	"testing"
)

func TestDnsEndpoints(t *testing.T) {
	got := dnsEndpoints([]string{"10.9.9.18", "1.1.1.1", "2001:4860:4860::8888", "", "https://example.com", "127.0.0.1:123"})
	want := []string{"10.9.9.18:53", "1.1.1.1:53", "[2001:4860:4860::8888]:53"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("endpoints = %v, want %v", got, want)
	}
}
