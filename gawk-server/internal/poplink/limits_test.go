package poplink

import "testing"

func TestLowerLimitTreatsZeroAsUnlimited(t *testing.T) {
	for _, tc := range []struct{ a, b, want int }{
		{0, 0, 0}, {-1, -1, 0}, {0, 5, 5}, {5, 0, 5}, {5, -1, 5}, {-1, 5, 5}, {3, 5, 3}, {5, 3, 3},
	} {
		if got := LowerLimit(tc.a, tc.b); got != tc.want {
			t.Errorf("LowerLimit(%d, %d) = %d, want %d", tc.a, tc.b, got, tc.want)
		}
	}
}

func TestTruncateUTF8CutsOnARune(t *testing.T) {
	for _, tc := range []struct {
		s    string
		n    int
		want string
	}{
		{"abc", 3, "abc"}, {"abcd", 3, "abc"}, {"aäb", 2, "a"}, {"aäb", 3, "aä"}, {"ä", 1, ""},
	} {
		if got := TruncateUTF8(tc.s, tc.n); got != tc.want {
			t.Errorf("TruncateUTF8(%q, %d) = %q, want %q", tc.s, tc.n, got, tc.want)
		}
	}
}
