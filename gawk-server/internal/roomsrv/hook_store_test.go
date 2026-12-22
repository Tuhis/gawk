package roomsrv

import (
	"context"

	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// hookStore is a LocalStore whose methods a test replaces one by one.
type hookStore struct {
	LocalStore
	shared       bool
	reserve      func(context.Context, *rooms.Room) error
	unreserve    func(context.Context, string)
	voiceRooms   func() int
	roomEnded    func(string)
	roomEmpty    func(string, bool)
	attachments  func(string, []rooms.Attachment)
	attachSecret func(string) (string, bool, error)
	epoch        func(string) (uint64, bool)
}

// storeHooks is the hookStore in o, installed on first use.
func storeHooks(o *Options) *hookStore {
	h, ok := o.Store.(*hookStore)
	if !ok {
		h = &hookStore{LocalStore: NewLocalStore()}
		o.Store = h
	}
	return h
}

func (h *hookStore) Shared() bool { return h.shared }

func (h *hookStore) Reserve(ctx context.Context, r *rooms.Room) error {
	if h.reserve == nil {
		return nil
	}
	return h.reserve(ctx, r)
}

func (h *hookStore) Unreserve(ctx context.Context, code string) {
	if h.unreserve != nil {
		h.unreserve(ctx, code)
	}
}

func (h *hookStore) VoiceRooms() int {
	if h.voiceRooms == nil {
		return 0
	}
	return h.voiceRooms()
}

func (h *hookStore) RoomEnded(code string) {
	if h.roomEnded != nil {
		h.roomEnded(code)
	}
}

func (h *hookStore) RoomEmpty(code string, empty bool) {
	if h.roomEmpty != nil {
		h.roomEmpty(code, empty)
	}
}

func (h *hookStore) AttachmentsChanged(code string, list []rooms.Attachment) {
	if h.attachments != nil {
		h.attachments(code, list)
	}
}

func (h *hookStore) AttachSecret(code string) (string, bool, error) {
	if h.attachSecret == nil {
		return "", false, nil
	}
	return h.attachSecret(code)
}

func (h *hookStore) Epoch(code string) (uint64, bool) {
	if h.epoch == nil {
		return h.LocalStore.Epoch(code)
	}
	return h.epoch(code)
}
