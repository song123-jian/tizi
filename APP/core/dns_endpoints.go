package main

import (
	"net"
	"net/netip"
)

// Android supplies IP literals. The cmfa DNS API requires host:port endpoints.
func dnsEndpoints(addresses []string) []string {
	endpoints := make([]string, 0, len(addresses))
	for _, address := range addresses {
		if ip, err := netip.ParseAddr(address); err == nil {
			endpoints = append(endpoints, net.JoinHostPort(ip.String(), "53"))
		}
	}
	return endpoints
}
