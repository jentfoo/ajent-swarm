package fleet

// Store bundles every persistence seam the manager writes through, so one
// implementation backs the whole surface. New requires one.
type Store interface {
	ChildStore
	TitleStore
	SettingsStore
	RecallStore
	AckStore
	ChainStore
	ParkStore
	GroupStore
	RecoveryStore
}
