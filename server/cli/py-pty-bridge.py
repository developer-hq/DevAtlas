#!/usr/bin/env python3
"""
Zero-dependency Python3 PTY bridge for DevAtlas Remote Server.

Used automatically on Linux/macOS remote hosts when native `node-pty` is not
available (e.g. offline/air-gapped servers or mismatched glibc).

Protocol:
  - argv: py-pty-bridge.py <cols> <rows> <cwd> -- <cmd> [args...]
  - stdin:  JSON lines: {"t":"i","d":"<base64>"} (input), {"t":"r","c":120,"r":32} (resize), {"t":"k"} (kill)
  - stdout: JSON lines: {"t":"p","pid":12345}, {"t":"o","d":"<base64>"}, {"t":"e","code":0,"sig":0}
"""

import base64
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios


def send_msg(obj):
    try:
        sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\n")
        sys.stdout.flush()
    except Exception:
        pass


def set_winsize(fd, cols, rows):
    try:
        ws = struct.pack("HHHH", max(1, int(rows)), max(1, int(cols)), 0, 0)
        fcntl.ioctl(fd, termios.TIOCSWINSZ, ws)
    except Exception:
        pass


def kill_group(pid):
    try:
        os.killpg(pid, signal.SIGKILL)
    except Exception:
        try:
            os.kill(pid, signal.SIGKILL)
        except Exception:
            pass


def main():
    argv = sys.argv[1:]
    try:
        sep = argv.index("--")
    except ValueError:
        sys.stderr.write("Usage: py-pty-bridge.py <cols> <rows> <cwd> -- <cmd> [args...]\n")
        sys.exit(2)

    cols = int(argv[0]) if sep > 0 else 120
    rows = int(argv[1]) if sep > 1 else 32
    cwd = argv[2] if sep > 2 else os.getcwd()
    cmd = argv[sep + 1 :]
    if not cmd:
        sys.stderr.write("Missing command\n")
        sys.exit(2)

    master_fd, slave_fd = pty.openpty()
    set_winsize(slave_fd, cols, rows)

    pid = os.fork()
    if pid == 0:
        try:
            os.setsid()
            fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
        except Exception:
            pass
        os.dup2(slave_fd, 0)
        os.dup2(slave_fd, 1)
        os.dup2(slave_fd, 2)
        if slave_fd > 2:
            os.close(slave_fd)
        os.close(master_fd)
        try:
            if cwd:
                os.chdir(cwd)
        except Exception:
            pass
        try:
            os.execvp(cmd[0], cmd)
        except Exception as err:
            sys.stderr.write(f"exec failed: {err}\n")
            os._exit(127)

    os.close(slave_fd)
    send_msg({"t": "p", "pid": pid})

    stdin_fd = sys.stdin.fileno()
    os.set_blocking(master_fd, False)
    os.set_blocking(stdin_fd, False)
    in_buf = b""
    exited = False
    exit_code = 0
    exit_sig = 0

    def reap_child():
        nonlocal exited, exit_code, exit_sig
        if exited:
            return True
        try:
            wpid, status = os.waitpid(pid, os.WNOHANG)
            if wpid == pid:
                exited = True
                if os.WIFEXITED(status):
                    exit_code = os.WEXITSTATUS(status)
                elif os.WIFSIGNALED(status):
                    exit_sig = os.WTERMSIG(status)
                    exit_code = 128 + exit_sig
                return True
        except ChildProcessError:
            exited = True
            return True
        return False

    while True:
        rlist = [master_fd, stdin_fd]
        try:
            readable, _, _ = select.select(rlist, [], [], 0.2)
        except (InterruptedError, ValueError):
            readable = []

        if master_fd in readable:
            try:
                chunk = os.read(master_fd, 16384)
                if chunk:
                    send_msg({"t": "o", "d": base64.b64encode(chunk).decode("ascii")})
                else:
                    if reap_child():
                        break
            except OSError:
                if reap_child():
                    break

        if stdin_fd in readable:
            try:
                raw = os.read(stdin_fd, 16384)
            except BlockingIOError:
                raw = b""
            except OSError:
                raw = b""
            if raw == b"":
                # Parent closed stdin -> terminate child cleanly
                kill_group(pid)
                break
            in_buf += raw
            while b"\n" in in_buf:
                line, in_buf = in_buf.split(b"\n", 1)
                if not line.strip():
                    continue
                try:
                    msg = json.loads(line.decode("utf-8", errors="replace"))
                except Exception:
                    continue
                kind = msg.get("t")
                if kind == "i":
                    try:
                        data = base64.b64decode(msg.get("d", ""))
                        os.write(master_fd, data)
                    except Exception:
                        pass
                elif kind == "r":
                    set_winsize(master_fd, msg.get("c", cols), msg.get("r", rows))
                    try:
                        os.killpg(pid, signal.SIGWINCH)
                    except Exception:
                        pass
                elif kind == "k":
                    kill_group(pid)

        if reap_child():
            # Drain any trailing output from master_fd
            for _ in range(16):
                try:
                    chunk = os.read(master_fd, 16384)
                    if not chunk:
                        break
                    send_msg({"t": "o", "d": base64.b64encode(chunk).decode("ascii")})
                except OSError:
                    break
            break

    try:
        os.close(master_fd)
    except Exception:
        pass
    send_msg({"t": "e", "code": exit_code, "sig": exit_sig})


if __name__ == "__main__":
    main()
