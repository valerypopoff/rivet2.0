import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

// A single owner holds unnamed kernel jobs, not one PowerShell process per run.
// Closing its handles kills every member, including detached descendants.
const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class ExecutionJobs {
  [StructLayout(LayoutKind.Sequential)] struct Limits {
    public long processTime,jobTime; public uint flags;
    public UIntPtr minWorking,maxWorking; public uint activeLimit; public UIntPtr affinity; public uint priority,scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct Io { public ulong readOp,writeOp,otherOp,readBytes,writeBytes,otherBytes; }
  [StructLayout(LayoutKind.Sequential)] struct Extended { public Limits basic; public Io io; public UIntPtr processMemory,jobMemory,peakProcess,peakJob; }
  [StructLayout(LayoutKind.Sequential)] struct Accounting { public long user,kernel,periodUser,periodKernel; public uint faults,total,active,terminated; }
  sealed class Job { public IntPtr handle; public string birth; }
  static readonly Dictionary<int,Job> jobs = new Dictionary<int,Job>();
  [DllImport("kernel32",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr security,string name);
  [DllImport("kernel32",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,ref Extended value,int length);
  [DllImport("kernel32",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
  [DllImport("kernel32",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
  [DllImport("kernel32",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,out Accounting value,int length,IntPtr returned);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
  static void Check(bool ok) { if(!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
  public static string Register(int pid) {
    if(pid<=0 || jobs.ContainsKey(pid)) throw new Exception("Invalid registration");
    using(var process=Process.GetProcessById(pid)) {
      var handle=process.Handle;
      string birth=process.StartTime.ToUniversalTime().Ticks.ToString();
      IntPtr job=CreateJobObject(IntPtr.Zero,null); Check(job!=IntPtr.Zero);
      try {
        var limits=new Extended(); limits.basic.flags=0x2000;
        Check(SetInformationJobObject(job,9,ref limits,Marshal.SizeOf(typeof(Extended))));
        Check(AssignProcessToJobObject(job,handle));
        if(process.HasExited) throw new Exception("Worker exited before registration");
        jobs.Add(pid,new Job {handle=job,birth=birth});
        return birth;
      } catch { CloseHandle(job); throw; }
    }
  }
  public static void Terminate(int pid,string birth) {
    Job job;
    if(!jobs.TryGetValue(pid,out job) || job.birth!=birth) throw new Exception("Unknown process owner");
    Check(TerminateJobObject(job.handle,1));
    var deadline=Stopwatch.StartNew();
    for(;;) {
      Accounting accounting;
      Check(QueryInformationJobObject(job.handle,1,out accounting,Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero));
      if(accounting.active==0) break;
      if(deadline.ElapsedMilliseconds>5000) throw new Exception("Process tree settlement unconfirmed");
      Thread.Sleep(10);
    }
    CloseHandle(job.handle); jobs.Remove(pid);
  }
  public static void Close() {
    foreach(var job in jobs.Values) CloseHandle(job.handle);
    jobs.Clear();
  }
}
'@
try {
  while($null -ne ($line=[Console]::ReadLine())) {
    $id=$null
    try {
      $request=$line | ConvertFrom-Json
      $id=$request.id
      if($request.type -eq 'register') {
        $birth=[ExecutionJobs]::Register([int]$request.pid)
        [Console]::WriteLine((@{ id=$id; birth=$birth } | ConvertTo-Json -Compress))
      } elseif($request.type -eq 'terminate') {
        [ExecutionJobs]::Terminate([int]$request.pid,[string]$request.birth)
        [Console]::WriteLine((@{ id=$id } | ConvertTo-Json -Compress))
      } elseif($request.type -eq 'close') {
        [ExecutionJobs]::Close()
        [Console]::WriteLine((@{ id=$id } | ConvertTo-Json -Compress))
        break
      } else { throw 'Invalid request' }
    } catch { [Console]::WriteLine((@{ id=$id; error='Execution job operation failed.' } | ConvertTo-Json -Compress)) }
  }
} finally { [ExecutionJobs]::Close() }
`;

export class WindowsProcessJobs {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #pending = new Map<number, { resolve(birth: string): void; reject(error: Error): void }>();
  readonly #exit: Promise<void>;
  #nextId = 0;
  #failure?: Error;
  #closing = false;
  #close?: Promise<void>;
  #buffer = '';
  constructor(onFailure: () => void) {
    this.#child = spawn('pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const fail = (error: Error) => {
      if (this.#failure) return;
      this.#failure = error;
      for (const pending of this.#pending.values()) pending.reject(error);
      this.#pending.clear();
      this.#child.kill();
      onFailure();
    };
    this.#child.stderr.resume();
    this.#child.on('error', fail);
    this.#child.stdin.on('error', fail);
    this.#child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      this.#buffer += chunk;
      if (this.#buffer.length > 64 * 1024) {
        fail(new Error('Invalid process job response.'));
        return;
      }
      for (;;) {
        const end = this.#buffer.indexOf('\n');
        if (end < 0) break;
        const line = this.#buffer.slice(0, end);
        this.#buffer = this.#buffer.slice(end + 1);
        try {
          const reply = JSON.parse(line) as { id: number; birth?: string; error?: string };
          const pending = this.#pending.get(reply.id);
          if (!pending) throw new Error('Unknown process job response.');
          this.#pending.delete(reply.id);
          if (reply.error) pending.reject(new Error(reply.error));
          else pending.resolve(reply.birth ?? '');
        } catch (error) {
          fail(error instanceof Error ? error : new Error('Invalid process job response.'));
        }
      }
    });
    this.#exit = new Promise((resolve) =>
      this.#child.once('close', (code) => {
        if (!this.#closing || this.#pending.size || code !== 0) fail(new Error('Execution job owner was lost.'));
        resolve();
      }),
    );
  }
  #request(type: string, pid?: number, birth?: string): Promise<string> {
    if (this.#failure) return Promise.reject(this.#failure);
    if (this.#closing && type !== 'close') return Promise.reject(new Error('Execution job owner is closing.'));
    return new Promise((resolve, reject) => {
      const id = ++this.#nextId;
      this.#pending.set(id, { resolve, reject });
      this.#child.stdin.write(JSON.stringify({ id, type, pid, birth }) + '\n');
    });
  }
  register(pid: number) {
    return this.#request('register', pid);
  }
  async terminate(pid: number, birth: string) {
    await this.#request('terminate', pid, birth);
  }
  close(): Promise<void> {
    if (this.#close) return this.#close;
    this.#closing = true;
    this.#close = (async () => {
      await this.#request('close');
      await this.#exit;
    })();
    return this.#close;
  }
}
