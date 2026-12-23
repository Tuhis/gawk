package roomsrv

// CheckJoin is CheckJoinWith for a join with neither a pass nor a share.
func (r *Registry) CheckJoin(code, creatorToken, attachSecret string, haveAttachSecret bool) (Grants, error) {
	return r.CheckJoinWith(code, JoinCreds{CreatorToken: creatorToken, AttachSecret: attachSecret, HaveAttach: haveAttachSecret})
}

// Peek is PeekWith for a peek that does not understand Ask to join.
func (r *Registry) Peek(code string, conn Conn) (*Peeker, error) {
	return r.PeekWith(code, false, conn)
}
