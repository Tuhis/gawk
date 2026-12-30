package roomsrv

import (
	"context"
	"errors"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// racingMint is a fixture whose first reservation is overtaken by another
// whole mint, which the free lock allows; it reports what was given back.
func racingMint(t *testing.T, mutate func(*Options), overtake func(*fixture)) (*fixture, *[]string) {
	t.Helper()
	var given []string
	f := newFixture(t, func(o *Options) {
		mutate(o)
		storeHooks(o).unreserve = func(_ context.Context, code string) { given = append(given, code) }
	})
	raced := false
	f.reg.store.(*hookStore).reserve = func(context.Context, *rooms.Room) error {
		if !raced {
			raced = true
			overtake(f)
		}
		return nil
	}
	return f, &given
}

// Every limit judged before the reservation is judged again after it: the
// lock is free in between, on a single pod too.
func TestAMintOvertakenByAnotherIsJudgedAgain(t *testing.T) {
	ctx := context.Background()
	t.Run("the last room slot", func(t *testing.T) {
		f, given := racingMint(t, func(o *Options) { o.MaxRooms = 1 }, func(f *fixture) { f.mint(t, "ABCDEF") })
		f.bc.set("GHJKMN", BroadcastState{Live: true})
		_, err := f.reg.Mint(ctx, MintRequest{BroadcastID: "GHJKMN", ResumeToken: f.tokens.MintResume("GHJKMN")})
		if !errors.Is(err, ErrMaxRooms) {
			t.Fatalf("Mint = %v, want ErrMaxRooms", err)
		}
		if n := f.reg.TotalStats().Dynamic; n != 1 || len(*given) != 1 {
			t.Fatalf("%d rooms, reservations given back %v", n, *given)
		}
	})
	t.Run("the last voice room", func(t *testing.T) {
		voice := func(o *Options) { voiceOpts(o); o.Voice.MaxRooms = 1 }
		mint := func(f *fixture, id string) MintResult {
			f.bc.set(id, BroadcastState{Live: true})
			res, err := f.reg.Mint(ctx, MintRequest{BroadcastID: id, ResumeToken: f.tokens.MintResume(id), Voice: true})
			if err != nil {
				t.Fatal(err)
			}
			return res
		}
		f, given := racingMint(t, voice, func(f *fixture) { mint(f, "ABCDEF") })
		// Still minted, without the voice, and under a code whose
		// reservation says so.
		if res := mint(f, "GHJKMN"); res.Voice || len(*given) != 1 || (*given)[0] == res.Code {
			t.Fatalf("mint = %+v, given back %v", res, *given)
		}
		if n := len(f.reg.VoiceRooms()); n != 1 {
			t.Fatalf("%d voice rooms over a limit of 1", n)
		}
	})
	t.Run("the same broadcast twice", func(t *testing.T) {
		var first MintResult
		f, given := racingMint(t, func(*Options) {}, func(f *fixture) { first = f.mint(t, "ABCDEF") })
		f.bc.set("ABCDEF", BroadcastState{Live: true})
		res, err := f.reg.Mint(ctx, MintRequest{BroadcastID: "ABCDEF", ResumeToken: f.tokens.MintResume("ABCDEF")})
		if err != nil || !res.Repeated || res.Code != first.Code || len(*given) != 1 {
			t.Fatalf("Mint = %+v, %v (first %s, given back %v), want the room it already has", res, err, first.Code, *given)
		}
	})
}
