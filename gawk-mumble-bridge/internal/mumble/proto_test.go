package mumble

import (
	"encoding/hex"
	"reflect"
	"testing"
)

// The bytes below are written by hand from Mumble.proto's field numbers
// (tag = field<<3 | wire type; 0 is a varint, 2 a length-delimited field),
// not produced by the encoder under test.

func unhex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// UserState.listening_channel_add is field 21 (tag a8 01) and
// listening_channel_remove field 22 (tag b0 01), both repeated uint32.
const (
	userStateListenAddHex = "0805" + // session 5
		"a80107" + // listen to 7
		"a801ac02" // listen to 300
	userStateListenHex = userStateListenAddHex +
		"b00109" // stop listening to 9
)

func TestUserStateListeningEncode(t *testing.T) {
	got := encodeUserState(userStateUpdate{Session: 5, ListenAdd: []uint32{7, 300}})
	if hex.EncodeToString(got) != userStateListenAddHex {
		t.Fatalf("encodeUserState = %x, want %s", got, userStateListenAddHex)
	}
	// Without listening fields nothing of them is written.
	if got := encodeUserState(userStateUpdate{Session: 5}); hex.EncodeToString(got) != "0805" {
		t.Fatalf("plain UserState = %x", got)
	}
}

func TestUserStateListeningDecode(t *testing.T) {
	u, err := decodeUserState(unhex(t, userStateListenHex))
	if err != nil {
		t.Fatal(err)
	}
	if !u.hasSession || u.session != 5 || !reflect.DeepEqual(u.listenAdd, []uint32{7, 300}) || !reflect.DeepEqual(u.listenDel, []uint32{9}) {
		t.Fatalf("decodeUserState = %+v", u)
	}
}

// ACL: channel_id 1, inherit_acls 2, groups 3, acls 4 (ChanACL: apply_here
// 1, apply_subs 2, inherited 3, user_id 4, group 5, grant 6, deny 7),
// query 5.
const aclSetHex = "080c" + // channel 12
	"1001" + // inherit_acls
	"2210" + "0801" + "1001" + "1800" + "2a03616c6c" + "3000" + "388e16" + // all: deny 0xb0e
	"2211" + "0801" + "1001" + "1800" + "2a0423746f6b" + "30af16" + "3800" // #tok: grant 0xb2f

func TestACLSetEncode(t *testing.T) {
	const deny = PermEnter | PermTraverse | PermSpeak | PermWhisper | PermTextMessage | PermListen
	if deny != 0xb0e || PermListen != 0x800 {
		t.Fatalf("permission bits: deny %#x, Listen %#x", deny, PermListen)
	}
	got := encodeACL(12, []ACLEntry{
		{Group: "all", ApplyHere: true, ApplySubs: true, Deny: deny},
		{Group: "#tok", ApplyHere: true, ApplySubs: true, Grant: deny | PermWrite | PermMove},
	})
	if hex.EncodeToString(got) != aclSetHex {
		t.Fatalf("encodeACL = %x, want %s", got, aclSetHex)
	}
	// What a report carries and a set must not: an entry is never sent as
	// inherited or for a user ID, whatever the caller left in it.
	again := encodeACL(12, []ACLEntry{
		{Group: "all", ApplyHere: true, ApplySubs: true, Deny: deny, Inherited: true, UserID: 4, HasUserID: true},
		{Group: "#tok", ApplyHere: true, ApplySubs: true, Grant: deny | PermWrite | PermMove},
	})
	if hex.EncodeToString(again) != aclSetHex {
		t.Fatalf("encodeACL with report fields = %x", again)
	}
}

func TestACLQueryEncode(t *testing.T) {
	if got := encodeACLQuery(12); hex.EncodeToString(got) != "080c2801" {
		t.Fatalf("encodeACLQuery = %x, want 080c2801 (channel_id 12, query true)", got)
	}
}

func TestACLReplyDecode(t *testing.T) {
	reply := "080c" + // channel 12
		"1001" + // inherit_acls
		"220f" + "0801" + "1001" + "1801" + "2a0461757468" + "308008" + // inherited, auth: grant 0x400
		"220c" + "0801" + "1000" + "1800" + "2003" + "3001" + "3800" + // own, user 3: grant Write, here only
		"2210" + "0801" + "1001" + "1800" + "2a03616c6c" + "3000" + "388e16" + // own, all: deny 0xb0e
		"2800" // query false
	st, err := decodeACL(unhex(t, reply))
	if err != nil {
		t.Fatal(err)
	}
	want := ACLState{Channel: 12, Inherit: true, Entries: []ACLEntry{
		{Group: "auth", ApplyHere: true, ApplySubs: true, Inherited: true, Grant: PermMakeTempChannel},
		{ApplyHere: true, UserID: 3, HasUserID: true, Grant: PermWrite},
		{Group: "all", ApplyHere: true, ApplySubs: true, Deny: 0xb0e},
	}}
	if !reflect.DeepEqual(st, want) {
		t.Fatalf("decodeACL = %+v, want %+v", st, want)
	}
	// What the encoder writes reads back as what was asked for.
	back, err := decodeACL(unhex(t, aclSetHex))
	if err != nil || len(back.Entries) != 2 || back.Entries[1].Group != "#tok" || back.Entries[1].Grant != 0xb2f || back.Entries[0].Inherited {
		t.Fatalf("decodeACL(encodeACL) = %+v %v", back, err)
	}
	// A truncated entry is an error, not a partial ACL.
	if _, err := decodeACL(unhex(t, "080c2210080110")); err == nil {
		t.Fatal("a truncated ACL decoded")
	}
}

// ChannelState.is_enter_restricted is field 12 (tag 60).
func TestChannelStateEnterRestrictedDecode(t *testing.T) {
	cs, err := decodeChannelState(unhex(t, "080c6001"))
	if err != nil || !cs.hasID || cs.id != 12 || cs.enterRestricted == nil || !*cs.enterRestricted {
		t.Fatalf("restricted: %+v %v", cs, err)
	}
	cs, err = decodeChannelState(unhex(t, "080c6000"))
	if err != nil || cs.enterRestricted == nil || *cs.enterRestricted {
		t.Fatalf("not restricted: %+v %v", cs, err)
	}
	// can_enter (13, tag 68) alone says nothing about the restriction.
	cs, err = decodeChannelState(unhex(t, "080c6801"))
	if err != nil || cs.enterRestricted != nil {
		t.Fatalf("can_enter only: %+v %v", cs, err)
	}
}
