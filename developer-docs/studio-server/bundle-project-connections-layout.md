# Bundle connection layout

The map uses `elkjs` 0.12.2 with ELK Layered, compound bundle/external groups,
top-to-bottom flow, and orthogonal routes. It preserves the accepted Saved latest
reference graph; layout choices never remove edges, change membership or claim
that a publication uses the current saved dependency.
All bundle members remain visible, including isolated projects. Starting from
those members, discovery follows outgoing references recursively. External
consumers of a member or shared dependency are excluded unless the bundle also
depends on them. Only declared direct references become edges; a genuine direct
edge is retained when another multi-hop dependency path connects the same projects.
Unit and browser checks compare the full arrow set within that dependency scope.

Warnings count only unverified bundle members and their reachable external
dependencies, including missing targets. Incomplete incoming consumers elsewhere
do not trigger inspection or a warning. Automatic recovery retains its bounded
request, revision checks, cache and cancellation; its results cannot broaden the
map to incoming-only consumers. This selection is browser-side and adds no work
to endpoint execution or ordinary catalog requests.

The shared modal-sizing owner lets Project connections grow beyond the ordinary
960px width to fit its diagram. It retains 16px viewport gutters and caps both
the dialog and its Atlaskit positioner to the screen. A wider-than-screen diagram
scrolls inside the modal; no resize listener or second graph layout is needed.
Left-button mouse drags on empty map space pan that same scroll container in
both directions. Project cards retain their click and keyboard actions; touch
scrolling and scrollbars keep their native behavior. Pointer capture keeps the
drag attached to the map until release, cancellation or lost capture, without
moving individual cards or rerunning layout. A changed layout also clears the
gesture: recovery or a metadata refresh may replace the captured element before
React receives its lost-capture event. The recovery browser case holds a drag
across this replacement and checks that the new map is no longer dragging.

The graph builder reads reference records only while visiting reachable catalog
projects. Excluded consumers cannot supply name/path hints for unavailable targets.
A target absent from the current catalog remains unavailable even if a stale
summary for that identity exists; it cannot introduce further edges or imply
complete coverage. Catalog metadata stays authoritative for available projects.
An advisory recovery response contains target IDs, so it retains existing
name/path hints when a target is absent from the catalog. Such a card stays
unavailable and incomplete; a current catalog entry still overrides old hints.

## Layout settings

Set `elk.layered.nodePlacement.strategy=NETWORK_SIMPLEX` and
`elk.layered.thoroughness=50` at both parent levels. Root options may leave
cluster layouts unchanged. Run one layout in one worker. Keep routes separate
so unrelated edges remain easy to trace on hover. The browser uses the
renderer's monospace font to measure paths and wraps them in full before
sending card sizes to ELK.

When changing ELK or layout options, check sparse graphs, cycles, shared
dependencies and dense meshes. Count crossings inside perpendicular segments
separately from collinear overlap, routes through cards and bends. Exclude
endpoints and self-intersections from crossing counts. Compare Manhattan
length and check arrow direction. Fewer crossings can hide coincident edges.

## Removing detours and sizing cards

Cards now use measured name widths, with 132–230px bounds. External cards with
paths retain a 160px minimum. The same browser font used for the title supplies
the width measurement; path wrapping and the possible second title line determine
height before ELK runs. This avoids reserving 230px for every short name while
keeping status labels and complete external paths readable. Overall map width
still depends on topology and can increase in exchange for straighter routes.

Network-simplex `nodeFlexibility.default=PORT_POSITION` applies at both hierarchy
levels. Attachment points may slide along their assigned side, preserving their
order, so nearby cards can connect vertically without tiny offset doglegs. Node
size flexibility remains disabled: ELK does not enlarge the measured cards.

Compound-graph routing can still overshoot a destination at a cluster boundary
and return to it. `bundleProjectConnectionsRoutes.ts` removes these local detours
after coordinate flattening. It considers one-corner replacements of three-segment
subpaths and accepts only fewer bends with no extra length. Endpoints, the outward
source direction, inward target direction and arrowheads remain unchanged.
Candidates must clear every card and the reserved cluster-title area, retain
clearance around other cards, and introduce no new wire overlaps or ambiguous
touches. Crossings with each other connection, including self-intersections, may
not increase. Multi-section routes retain their original junction topology.

Cleanup has a shared budget of 100,000 geometry checks. On exhaustion, accepted
safe shortcuts remain and all remaining ELK routes are retained. It never omits
edges or starts a second layout search. The endpoint execution path is unchanged.

## Regression ownership

`tests/bundle-project-connections.test.ts` checks outgoing dependency membership,
excluded incoming consumers and their own dependencies, missing targets and scoped
warnings, every retained direct edge, cycles within and across clusters, isolated
nodes, non-overlapping cards and orthogonal routes outside unrelated cards. A
dense fixture compares the selected
refinement with the previous configuration, checking shorter routes without
additional proper crossings.
Shortcut cases cover the hierarchy return loop, unchanged port direction, card
and title obstacles, crossing/overlap/touch rejection, junction preservation and
complete connection retention when the cleanup budget is exhausted.

`playwright-observe/bundle-project-connections.spec.ts` verifies real worker loading,
retry after a worker-load failure, worker termination on close, focus return, project
opening, the shared modal theme/backdrop, and fixed-size arrowheads during hover.
It also checks tooltip removal and full wrapped external paths within card bounds,
including Cyrillic/CJK path text and a two-line project name.
It also checks narrower short-name cards and status-label fit.
It excludes shared-library consumers with incomplete metadata without requesting
recovery, and keeps incoming-only recovery facts outside the map. Relevant
incomplete-metadata warnings remain visible independently of layout success.

Test resizing from 1920px to 1280px and 620px and back. Check clamping and
scrolling, dragging empty space in both axes, release outside the map, opening
a project after dragging and a recovery response replacing the map mid-drag.

## Primary references

- [ELK Layered phases and configuration](https://eclipse.dev/elk/blog/posts/2025/25-08-21-layered.html)
- [Hierarchical greedy switching](https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-crossingMinimization-greedySwitchHierarchical-type.html)
- [Node placement strategies](https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-nodePlacement-strategy.html)
- [Movable port positions](https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-nodePlacement-networkSimplex-nodeFlexibility.html)
- [Search thoroughness](https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-thoroughness.html)
- [Edge merging semantics](https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-mergeEdges.html)
