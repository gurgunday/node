#!/usr/bin/env python3
"""Time one command under two Node.js binaries, alternating between them.

Throwaway helper for the Sparkplug+ comparison. Each round runs the command
once per binary, and the order flips every round, so slow drift on a shared
runner affects both binaries equally. Differences are computed per round
(paired), which removes most of the round-to-round noise.
"""

import argparse
import json
import math
import os
import resource
import statistics
import subprocess
import sys
import time

# Two-sided 95% Student t critical values, indexed by degrees of freedom.
T95 = [
  None, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
  2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086,
  2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042,
]


def t95(df):
  if df < len(T95):
    return T95[df]
  if df <= 60:
    return 2.02
  return 1.98


def run_once(binary, args, cwd):
  before = resource.getrusage(resource.RUSAGE_CHILDREN)
  start = time.perf_counter()
  proc = subprocess.run(
    [binary, *args], cwd=cwd, stdin=subprocess.DEVNULL,
    stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, check=False)
  wall = time.perf_counter() - start
  after = resource.getrusage(resource.RUSAGE_CHILDREN)
  cpu = ((after.ru_utime - before.ru_utime) +
         (after.ru_stime - before.ru_stime))
  return {
    'wall': wall,
    'cpu': cpu,
    'code': proc.returncode,
    'stderr': proc.stderr.decode('utf-8', 'replace')[-2000:],
  }


def paired(base, new):
  """Relative change of new against base, with a 95% confidence interval."""
  diffs = [n - b for b, n in zip(base, new)]
  n = len(diffs)
  mean_base = statistics.fmean(base)
  mean_diff = statistics.fmean(diffs)
  if n < 2:
    return {'pct': 100 * mean_diff / mean_base, 'lo': None, 'hi': None}
  half = t95(n - 1) * statistics.stdev(diffs) / math.sqrt(n)
  return {
    'pct': 100 * mean_diff / mean_base,
    'lo': 100 * (mean_diff - half) / mean_base,
    'hi': 100 * (mean_diff + half) / mean_base,
  }


def describe(change):
  pct = change['pct']
  word = 'faster' if pct < 0 else 'slower'
  text = f'{abs(pct):.2f}% {word}'
  if change['lo'] is None:
    return text
  significant = change['lo'] > 0 or change['hi'] < 0
  text += f" (95% CI {change['lo']:+.2f}% to {change['hi']:+.2f}%)"
  return text if significant else f'no significant change: {text}'


def main():
  parser = argparse.ArgumentParser(description=__doc__)
  parser.add_argument('--name', required=True)
  parser.add_argument('--base', required=True, help='baseline node binary')
  parser.add_argument('--new', required=True, help='node binary under test')
  parser.add_argument('--rounds', type=int, default=15)
  parser.add_argument('--warmup', type=int, default=1)
  parser.add_argument('--cwd', default=None)
  parser.add_argument('--allow-failure', action='store_true',
                      help='accept a non-zero exit code if both binaries agree')
  parser.add_argument('--json', default=None, help='write raw samples here')
  parser.add_argument('--summary', default=None,
                      help='append a Markdown summary to this file')
  parser.add_argument('command', nargs=argparse.REMAINDER,
                      help='arguments passed to each binary, after --')
  opts = parser.parse_args()

  args = opts.command[1:] if opts.command[:1] == ['--'] else opts.command
  if not args:
    parser.error('no command given')
  binaries = {
    'base': os.path.abspath(opts.base),
    'new': os.path.abspath(opts.new),
  }

  for _ in range(opts.warmup):
    for label in ('base', 'new'):
      result = run_once(binaries[label], args, opts.cwd)
      if result['code'] != 0:
        print(f"[{opts.name}] warmup with {label} exited with "
              f"{result['code']}:\n{result['stderr']}", file=sys.stderr)

  samples = {'base': [], 'new': []}
  for i in range(opts.rounds):
    order = ('base', 'new') if i % 2 == 0 else ('new', 'base')
    for label in order:
      samples[label].append(run_once(binaries[label], args, opts.cwd))
    b, n = samples['base'][-1], samples['new'][-1]
    print(f"[{opts.name}] round {i + 1}/{opts.rounds}: "
          f"base {b['wall']:.3f}s  new {n['wall']:.3f}s", flush=True)

  codes = {label: sorted({s['code'] for s in samples[label]})
           for label in samples}
  wall = {label: [s['wall'] for s in samples[label]] for label in samples}
  cpu = {label: [s['cpu'] for s in samples[label]] for label in samples}
  wall_change = paired(wall['base'], wall['new'])
  cpu_change = paired(cpu['base'], cpu['new'])

  lines = [
    f'### {opts.name}',
    '',
    f"`node {' '.join(args)}`, {opts.rounds} alternating rounds",
    '',
    '| Binary | Wall mean (s) | Wall sd (s) | Wall median (s) |'
    ' CPU mean (s) | Exit codes |',
    '|---|---|---|---|---|---|',
  ]
  for label, title in (('base', 'base'), ('new', 'PR')):
    sd = statistics.stdev(wall[label]) if opts.rounds > 1 else 0.0
    lines.append(
      f'| {title} | {statistics.fmean(wall[label]):.3f} | {sd:.3f} |'
      f' {statistics.median(wall[label]):.3f} |'
      f' {statistics.fmean(cpu[label]):.3f} | {codes[label]} |')
  lines += [
    '',
    f'- Wall time, PR against base: {describe(wall_change)}',
    f'- CPU time (user + sys), PR against base: {describe(cpu_change)}',
    '',
  ]
  if codes['base'] != codes['new']:
    lines += ['**Exit codes differ between the binaries; do not trust '
              'this comparison.**', '']
  report = '\n'.join(lines)
  print(report)
  if opts.summary:
    os.makedirs(os.path.dirname(os.path.abspath(opts.summary)), exist_ok=True)
    with open(opts.summary, 'a', encoding='utf-8') as f:
      f.write(report + '\n')
  if opts.json:
    os.makedirs(os.path.dirname(os.path.abspath(opts.json)), exist_ok=True)
    with open(opts.json, 'w', encoding='utf-8') as f:
      json.dump({
        'name': opts.name, 'args': args, 'rounds': opts.rounds,
        'wall': wall, 'cpu': cpu, 'exit_codes': codes,
        'wall_change': wall_change, 'cpu_change': cpu_change,
      }, f, indent=2)
  if codes['base'] != codes['new']:
    return 1
  if codes['base'] != [0] and not opts.allow_failure:
    print(f"[{opts.name}] command failed: exit codes {codes['base']}\n"
          f"{samples['base'][-1]['stderr']}", file=sys.stderr)
    return 1
  return 0


if __name__ == '__main__':
  sys.exit(main())
