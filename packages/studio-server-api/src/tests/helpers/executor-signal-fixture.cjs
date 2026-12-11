// Windows process.kill terminates a process instead of delivering POSIX SIGTERM.
// Let this test-owned child exercise the application's actual SIGTERM handlers.
process.on('message', (message) => {
  if (message === 'rivet-test-sigterm') {
    process.emit('SIGTERM');
    process.disconnect();
  }
});
