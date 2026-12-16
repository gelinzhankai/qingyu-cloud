package cloud

import (
	"os"
	"path/filepath"
	"syscall"
)

func trustedMeterFD(fd, kind int) bool {
	var st syscall.Stat_t
	return syscall.Fstat(fd, &st) == nil && st.Uid == 0 && st.Mode&0022 == 0 && int(st.Mode)&syscall.S_IFMT == kind
}

func openMeterFile(path string) (*os.File, error) {
	// Pin the checked directory, reject symlinks and never wait on a FIFO.
	const flags = syscall.O_RDONLY | syscall.O_NOFOLLOW | syscall.O_CLOEXEC | syscall.O_NONBLOCK | syscall.O_NOCTTY
	dir, err := syscall.Open(filepath.Dir(path), flags|syscall.O_DIRECTORY, 0)
	if err != nil {
		return nil, err
	}
	defer syscall.Close(dir)
	if !trustedMeterFD(dir, syscall.S_IFDIR) {
		return nil, errMeter
	}
	fd, err := syscall.Openat(dir, filepath.Base(path), flags, 0)
	if err != nil {
		return nil, err
	}
	if !trustedMeterFD(fd, syscall.S_IFREG) {
		syscall.Close(fd)
		return nil, errMeter
	}
	return os.NewFile(uintptr(fd), "meter"), nil
}
