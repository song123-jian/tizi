package luckycore

// CapabilitySupport describes protocol and integration features that callers
// may rely on. The values are intentionally explicit so an experimental core
// cannot be mistaken for a Mihomo-compatible replacement.
type CapabilitySupport struct {
	TCPProxy                 bool `json:"tcpProxy"`
	UDPProxy                 bool `json:"udpProxy"`
	TUN                      bool `json:"tun"`
	DNSPolicy                bool `json:"dnsPolicy"`
	RuleEngine               bool `json:"ruleEngine"`
	SubscriptionParser       bool `json:"subscriptionParser"`
	ControllerAPI            bool `json:"controllerApi"`
	AutomaticFailover        bool `json:"automaticFailover"`
	ExplicitInterfaceBinding bool `json:"explicitInterfaceBinding"`
	LoopbackMetrics          bool `json:"loopbackMetrics"`
}

// CapabilitySafety is the admission contract for future application
// integration. ProductionReady must remain false until protocol-equivalent
// TUN/DNS/UDP/rule/controller behavior and desktop rollback are verified.
type CapabilitySafety struct {
	ProductionReady     bool `json:"productionReady"`
	ExternalIntegration bool `json:"externalIntegration"`
	CredentialsPrinted  bool `json:"credentialsPrinted"`
}

// CapabilitySet is a stable, machine-readable description returned by the
// local capability probe. It contains no credentials or node information.
type CapabilitySet struct {
	SchemaVersion int               `json:"schemaVersion"`
	Core          string            `json:"core"`
	Status        string            `json:"status"`
	Transport     string            `json:"transport"`
	Frontends     []string          `json:"frontends"`
	Supports      CapabilitySupport `json:"supports"`
	Safety        CapabilitySafety  `json:"safety"`
}

// Capabilities returns the current LuckyCore admission contract.
func Capabilities() CapabilitySet {
	return CapabilitySet{
		SchemaVersion: 1,
		Core:          "luckycore",
		Status:        "experimental",
		Transport:     "hysteria2-tcp",
		Frontends:     []string{"socks5", "http-connect"},
		Supports: CapabilitySupport{
			TCPProxy:                 true,
			UDPProxy:                 false,
			TUN:                      false,
			DNSPolicy:                false,
			RuleEngine:               false,
			SubscriptionParser:       false,
			ControllerAPI:            false,
			AutomaticFailover:        false,
			ExplicitInterfaceBinding: true,
			LoopbackMetrics:          true,
		},
		Safety: CapabilitySafety{
			ProductionReady:     false,
			ExternalIntegration: false,
			CredentialsPrinted:  false,
		},
	}
}
