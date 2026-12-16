package cloud

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"errors"
	"fmt"
	"strings"

	"golang.org/x/crypto/argon2"
)

var errInvalidSeed = errors.New("invalid authenticator secret")

// Version 1 records contain a random 16-byte salt and a 32-byte Argon2id
// digest. Work factors are fixed here, never inferred from database input.
func derivePassword(password string, salt []byte) []byte {
	return argon2.IDKey([]byte(password), salt, 2, 19*1024, 1, 32)
}

func hashPassword(password string) []byte {
	var record [49]byte
	record[0] = 1
	rand.Read(record[1:17])
	copy(record[17:], derivePassword(password, record[1:17]))
	return record[:]
}

func passwordMatches(password string, record []byte) bool {
	// Always run the same KDF for missing accounts and invalid records.
	if len(record) != 49 {
		record = make([]byte, 49)
	}
	digest := derivePassword(password, record[1:17])
	return subtle.ConstantTimeCompare(digest, record[17:]) == 1 && record[0] == 1
}

// Only for uniformly random, high-entropy tokens, never for passwords.
func tokenDigest(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

func decodeOTPSecret(secret string) ([]byte, error) {
	s := strings.ToUpper(strings.TrimSpace(secret))
	if len(s) > 104 || strings.ContainsAny(s, "\r\n") {
		return nil, errInvalidSeed
	}
	enc := base32.StdEncoding.WithPadding(base32.NoPadding)
	if strings.HasSuffix(s, "=") {
		enc = base32.StdEncoding
	}
	key, err := enc.DecodeString(s)
	if err != nil || len(key) < 16 || len(key) > 64 || enc.EncodeToString(key) != s {
		return nil, errInvalidSeed
	}
	return key, nil
}

// RFC 6238 with the SHA-1 / six-digit / 30-second authenticator profile.
// Return the newest matching step so a previously accepted code cannot be
// reused, including via the adjacent time windows.
func matchOTP(key []byte, code string, now, last int64) (int64, bool) {
	if len(code) != 6 {
		return 0, false
	}
	match := int64(-1)
	for step := now/30 - 1; step <= now/30+1; step++ {
		var block [8]byte
		binary.BigEndian.PutUint64(block[:], uint64(step))
		mac := hmac.New(sha1.New, key)
		mac.Write(block[:])
		sum := mac.Sum(nil)
		offset := sum[len(sum)-1] & 15
		n := binary.BigEndian.Uint32(sum[offset:]) & 0x7fffffff
		if subtle.ConstantTimeCompare([]byte(fmt.Sprintf("%06d", n%1000000)), []byte(code)) == 1 {
			match = step
		}
	}
	return match, match >= 0 && match > last
}
