const bits = (n) => Array.from({ length: 1 << n }, (_, i) => Array.from({ length: n }, (_, j) => !!(i & (1 << j))));
const [N, B, S] = ['number', 'boolean', 'string'];
export const contract = {
  bracket: { winnerA: N, winnerB: N, champion: N, winningScore: N, finalTie: B },
  rights: { decision: S, mayPreview: B, needsCredit: B, receipt: S },
  voucher: { state1: S, state2: S, state3: S, accepted1: B, accepted2: B, accepted3: B, recovered: B },
};
export function bracket(x) {
  // Rank all eligible acts directly. Derive finalists from the ranked list.
  const live = [1, 2, 3, 4].filter((i) => !x['out' + i]).sort((a, b) => x['score' + b] - x['score' + a] || a - b);
  const winnerA = live.find((i) => i === 1 || i === 4) ?? 0,
    winnerB = live.find((i) => i === 2 || i === 3) ?? 0,
    champion = live[0] ?? 0;
  return {
    winnerA,
    winnerB,
    champion,
    winningScore: champion ? x['score' + champion] : 0,
    finalTie: !!winnerA && !!winnerB && x['score' + winnerA] === x['score' + winnerB],
  };
}
function* brackets() {
  const scores = [-7, 0, 9];
  const extra = [
    [5, 2.1, 2.1, 2.1],
    [3, 3.00001, 3.00001, 3.00001],
    [-5, -3, -8.5, -3],
    [0, -0.01, -0.2, 0],
    [1e6, 2, 3, 10],
    [-7, -7.01, -7, -7.01],
    [-100, -2, -1, -0.01],
  ];
  for (const a of scores)
    for (const b of scores) for (const c of scores) for (const d of scores) extra.push([a, b, c, d]);
  for (const [score1, score2, score3, score4] of extra)
    for (const [out1, out2, out3, out4] of bits(4)) yield { score1, score2, score3, score4, out1, out2, out3, out4 };
}
export function rights(x) {
  const {
    today,
    firstDay,
    lastDay,
    revoked,
    internal,
    territoryOK,
    cleared,
    editorial,
    creditReady,
    exclusive,
    partner,
    assetId,
  } = x;
  const decision = [
    [firstDay > lastDay, 'INVALID'],
    [revoked, 'REVOKED'],
    [today < firstDay, 'EMBARGO'],
    [today > lastDay, 'EXPIRED'],
    [internal, 'INTERNAL'],
    [!territoryOK, 'REGION'],
    [exclusive && partner, 'EXCLUSIVE'],
    [!cleared && !editorial, 'CLEARANCE'],
    [editorial && !creditReady, 'CREDIT'],
    [true, 'PUBLISH'],
  ].find(([match]) => match)[1];
  const mayPreview =
    firstDay <= lastDay && !revoked && today <= lastDay && (internal || (today >= firstDay && territoryOK));
  return {
    decision,
    mayPreview,
    needsCredit: editorial && ['PUBLISH', 'CREDIT'].includes(decision),
    receipt: assetId + '|' + decision,
  };
}
function* licenses() {
  const days = [
    [4, 5, 8],
    [5, 5, 8],
    [6, 5, 8],
    [8, 5, 8],
    [9, 5, 8],
    [5, 5, 5],
    [4, 5, 5],
    [6, 5, 5],
    [2, 5, 4],
    [4.5, 5, 4],
    [6, 5, 4],
    [-0.01, -2, 0],
  ];
  const ids = ['', 'A\r\nB', '{{decision}}', ' ID | 7 ', '001', '🎞️', 'Файл', '0', 'null', 'a\tb', 'X\rZ', '|'];
  for (const [i, [today, firstDay, lastDay]] of days.entries())
    for (const [revoked, internal, territoryOK, cleared, editorial, creditReady, exclusive, partner] of bits(8))
      yield {
        today,
        firstDay,
        lastDay,
        revoked,
        internal,
        territoryOK,
        cleared,
        editorial,
        creditReady,
        exclusive,
        partner,
        assetId: ids[i],
      };
}
export function step(state, action, staff) {
  const t = new Map([
    [
      'OPEN',
      new Map([
        ['HOLD', 'HELD'],
        ...(staff
          ? [
              ['CANCEL', 'VOID'],
              ['REDEEM', 'USED'],
            ]
          : []),
      ]),
    ],
    ['HELD', new Map([['RELEASE', 'OPEN'], ['REDEEM', 'USED'], ...(staff ? [['CANCEL', 'VOID']] : [])])],
  ]);
  const next = t.get(state)?.get(action);
  return { state: next ?? state, accepted: next !== undefined };
}
export function voucher(x) {
  const ret = {},
    flags = [];
  let state = x.initial;
  for (let i = 1; i <= 3; i++) {
    const v = step(state, x['action' + i], x['staff' + i]);
    state = v.state;
    ret['state' + i] = state;
    ret['accepted' + i] = v.accepted;
    flags.push(v.accepted);
  }
  ret.recovered = flags.some((v, i) => v && flags.slice(0, i).includes(false));
  return ret;
}
function* vouchers() {
  const actions = ['HOLD', 'RELEASE', 'REDEEM', 'CANCEL', 'OTHER'];
  const seq = actions.flatMap((a) => actions.flatMap((b) => actions.map((c) => [a, b, c])));
  for (const invalid of ['hold', ' REDEEM', 'CANCEL ', '', 'RELEASE\n', '__proto__'])
    seq.push([invalid, 'HOLD', 'REDEEM'], ['HOLD', invalid, 'RELEASE'], ['HOLD', 'RELEASE', invalid]);
  for (const initial of ['OPEN', 'HELD', 'USED', 'VOID'])
    for (const [action1, action2, action3] of seq)
      for (const [staff1, staff2, staff3] of bits(3))
        yield { initial, action1, action2, action3, staff1, staff2, staff3 };
}
export function fixtures(id, { smoke = false } = {}) {
  const oracle = { bracket, rights, voucher }[id];
  const inputs = { bracket: brackets, rights: licenses, voucher: vouchers }[id]();
  const cases = [];
  for (const x of inputs) {
    cases.push({ x, expected: oracle(x) });
    if (smoke) break;
  }
  return cases;
}
