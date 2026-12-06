import assert from 'node:assert/strict';

// Called by the separate always-run cleanup step as well as ordinary completion.
// A cancelled Docker client is not evidence that its container stopped.
export async function settleCiActor({ actor, target, inspect, stop, remove, readSettlement, rememberRemoval }) {
  assert.match(actor.id, /^[a-f0-9]{64}$/);
  const check = async () => {
    const live = await inspect(actor.id);
    if (!live) {
      assert.equal(actor.removalIssued, true, 'Actor disappeared without its original removal intent');
      return null;
    }
    assert.equal(live.Id, actor.id);
    assert.equal(live.Config.Image, actor.image);
    assert.equal(live.Config.Labels?.['rivet.ci.retained'], actor.label);
    return live;
  };
  let live = await check();
  if (!live) return { actorId: actor.id, acceptedWorkSettled: true, reconciledRemoval: true };
  const neverStarted = live.State.Status === 'created' && live.State.Running === false;
  if (live.State.Running) {
    await stop(actor.id);
    live = await check();
  }
  assert.equal(live.State.Running, false, 'Portable actor exit is unconfirmed');
  assert.ok(['exited', 'created'].includes(live.State.Status), 'Portable actor state is uncertain');
  if (!neverStarted) {
    const settlement = await readSettlement();
    assert.equal(settlement.clusterUid, target.clusterUid);
    assert.equal(settlement.namespace, target.namespace);
    assert.equal(settlement.acceptedWorkSettled, true, 'Accepted work settlement is unconfirmed');
  }
  if (actor.removalIssued) throw Error('Actor removal is unconfirmed; observe without replay');
  await rememberRemoval?.(); // Durable intent after settlement, before the delete.
  await remove(actor.id);
  return { actorId: actor.id, acceptedWorkSettled: true, neverStarted };
}
