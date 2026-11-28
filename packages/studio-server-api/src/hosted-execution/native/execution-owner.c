// One Linux execution process and its descendants, including detached children.
// No protocol or user data is interpreted here. Node retains its direct IPC fd.
#define _GNU_SOURCE
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static int parent_is(pid_t pid, pid_t expected) {
  char path[64], line[4096], state;
  int parent = -1;
  snprintf(path, sizeof(path), "/proc/%d/stat", pid);
  FILE *file = fopen(path, "r");
  if (!file) return 0;
  size_t length = fread(line, 1, sizeof(line) - 1, file);
  line[length] = '\0';
  fclose(file);
  char *end = length ? strrchr(line, ')') : NULL;
  return end && sscanf(end + 2, "%c %d", &state, &parent) == 2 && parent == expected;
}

static int stop_children(void) {
  char path[96];
  pid_t self = getpid();
  snprintf(path, sizeof(path), "/proc/%d/task/%d/children", self, self);
  FILE *file = fopen(path, "r");
  if (!file) return -1;
  int pid, failed = 0;
  while (fscanf(file, "%d", &pid) == 1) {
    // A pidfd fences PID reuse between inspection and either signal.
    int fd = (int)syscall(SYS_pidfd_open, pid, 0);
    if (fd < 0) { if (errno != ESRCH) failed = 1; continue; }
    if (parent_is(pid, self)) {
      if (syscall(SYS_pidfd_send_signal, fd, SIGSTOP, NULL, 0) < 0 && errno != ESRCH) failed = 1;
      if (syscall(SYS_pidfd_send_signal, fd, SIGKILL, NULL, 0) < 0 && errno != ESRCH) failed = 1;
    }
    close(fd);
  }
  if (ferror(file)) failed = 1;
  fclose(file);
  return failed ? -1 : 0;
}

static int status_code(int status) {
  return WIFEXITED(status) ? WEXITSTATUS(status) : WIFSIGNALED(status) ? 128 + WTERMSIG(status) : 1;
}

int main(int argc, char **argv) {
  if (argc < 4 || strcmp(argv[1], "--parent") != 0) return 1;
  char *end;
  long owner = strtol(argv[2], &end, 10);
  if (*end || owner <= 0 || getppid() != owner) return 1;
  sigset_t signals, original;
  sigemptyset(&signals);
  sigaddset(&signals, SIGCHLD);
  sigaddset(&signals, SIGTERM);
  sigaddset(&signals, SIGINT);
  sigaddset(&signals, SIGHUP);
  if (sigprocmask(SIG_BLOCK, &signals, &original) < 0 ||
      prctl(PR_SET_CHILD_SUBREAPER, 1) < 0 || prctl(PR_SET_PDEATHSIG, SIGTERM) < 0 || getppid() != owner) return 1;
  // Missing kernel support fails before any authored execution is possible.
  int probe = (int)syscall(SYS_pidfd_open, getpid(), 0);
  if (probe < 0) return 1;
  close(probe);

  pid_t self = getpid();
  pid_t child = fork();
  if (child < 0) return 1;
  if (child == 0) {
    if (prctl(PR_SET_PDEATHSIG, SIGKILL) < 0 || getppid() != self ||
        sigprocmask(SIG_SETMASK, &original, NULL) < 0) _exit(1);
    execvp(argv[3], &argv[3]);
    _exit(127);
  }
  // Only Node owns the channel. Holding an extra copy would hide its exit.
  const char *channel = getenv("NODE_CHANNEL_FD");
  if (channel) {
    long fd = strtol(channel, &end, 10);
    if (!*end && fd >= 3 && fd <= 1024) close((int)fd);
  }
  const char *credits = getenv("RIVET_CAPTURE_CREDIT_FD");
  if (credits && strcmp(credits, "4") == 0) close(4);
  const char *frames = getenv("RIVET_EXECUTION_FRAME_FD");
  if (frames && strcmp(frames, "5") == 0) close(5);

  int result = 1, stopping = 0;
  while (!stopping) {
    int status;
    pid_t exited;
    while ((exited = waitpid(-1, &status, WNOHANG)) > 0) {
      if (exited == child) { result = status_code(status); stopping = 1; }
    }
    if (stopping) break;
    int received;
    if (sigwait(&signals, &received) != 0) break;
    if (received != SIGCHLD) { result = 128 + received; stopping = 1; }
  }

  // Killing each current direct child reparents its descendants to this
  // subreaper. Repeat until waitpid proves there are no descendants left.
  // Observation errors retain ownership instead of claiming a clean exit.
  const struct timespec pause = { .tv_sec = 0, .tv_nsec = 10000000 };
  for (;;) {
    int status;
    pid_t exited;
    do { exited = waitpid(-1, &status, WNOHANG); } while (exited > 0);
    if (exited < 0 && errno == ECHILD) break;
    (void)stop_children();
    nanosleep(&pause, NULL);
  }
  return result;
}
