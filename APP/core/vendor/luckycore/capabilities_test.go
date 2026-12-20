package luckycore

import "testing"

func TestCapabilitiesKeepExperimentalCoreOutOfProductionSelection(t *testing.T) {
	capabilities := Capabilities()
	if capabilities.SchemaVersion != 1 || capabilities.Core != "luckycore" || capabilities.Status != "experimental" {
		t.Fatalf("unexpected capability identity: %+v", capabilities)
	}
	if !capabilities.Supports.TCPProxy || capabilities.Supports.UDPProxy || capabilities.Supports.TUN {
		t.Fatalf("unexpected proxy capability boundary: %+v", capabilities.Supports)
	}
	if capabilities.Supports.DNSPolicy || capabilities.Supports.RuleEngine || capabilities.Supports.ControllerAPI || capabilities.Supports.AutomaticFailover {
		t.Fatalf("unexpected integration capability boundary: %+v", capabilities.Supports)
	}
	if capabilities.Safety.ProductionReady || capabilities.Safety.ExternalIntegration || capabilities.Safety.CredentialsPrinted {
		t.Fatalf("unexpected safety gate: %+v", capabilities.Safety)
	}
}
