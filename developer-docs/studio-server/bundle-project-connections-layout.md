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

## Layout study, 29 November 2026

Compared crossing refinement, hierarchy sweeps, multiple fixed seeds, node-placement
strategies, higher search effort, shared ports, edge merging, and high-degree-node
treatment. Two read-only local catalog components and two synthetic graphs covered
sparse references, shared dependencies, cycles and a dense layered mesh. No project
bodies were loaded or changed for the catalog study.

The selected configuration uses `elk.layered.nodePlacement.strategy=NETWORK_SIMPLEX`
and `elk.layered.thoroughness=50` on **both** parent levels. Root-only options do not
necessarily change layout inside each cluster. The renderer still runs one layout
in one worker; the exploratory candidate loop is not part of the application.

The comparison used the original 66px fixed-height cards. External cards now grow
to fit visible paths; these historical measurements explain the chosen algorithm
and are not a claim about every subsequent set of card dimensions. The browser
measures path glyphs using the same monospace font as rendering before submitting
the card sizes to ELK. Paths wrap in full, without a hover tooltip or ellipsis.

| Graph | Projects / edges | Proper crossings before / after | Route length before / after |
| --- | --- | --- | --- |
| Local dense bundle | 9 / 19 | 5 / 4 | 7,233 / 6,000 |
| Local sparse component | 5 / 4 | 0 / 0 | 370 / 371 |
| Synthetic shared-dependency bundle | 9 / 21 | 7 / 7 | 8,303 / 7,418 |
| Synthetic dense mesh | 16 / 48 | 180 / 180 | 65,293 / 33,206 |

These are geometric comparisons, not runtime or production latency measurements.
A proper crossing is an intersection inside perpendicular line segments, excluding
their endpoints and same-edge intersections. Route length is the sum of Manhattan
segment lengths in layout coordinates. Collinear overlap and routes through cards
were checked separately; the chosen results introduce neither. The selected option
does not improve every metric on every graph: the sparse route grows by one unit,
and some layouts use more bends. It reduces route length and one crossing in the
actual dense component without adding crossings in these samples.

## Alternatives deliberately omitted

- Hierarchical greedy switching alone did not improve these samples. Sweep-direction
  changes and fixed-seed changes sometimes increased crossings.
- Search effort of 100 or 200 produced no improvement over 50 here.
- `mergeEdges` reduced crossings substantially, but also produced long coincident
  routes between unrelated edges. A lower crossing score would overstate readability;
  the application retains separate routes and hover tracing instead.
- Explicit shared input/output port experiments increased crossings in the local
  dense component. High-degree-node treatment did not improve it.
- Model-order cycle breaking is unsupported in the tested nested configuration;
  the application retains supported cycle handling and all original arrow directions.

Crossing minimization is heuristic. These results are not a guarantee of an optimal
or crossing-free drawing for every bundle. Recheck graph preservation, card/route
geometry and readability when updating ELK or changing layout parameters.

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

A controlled comparison of the local nine-project/19-edge sample used estimated
name widths without external path blocks, isolating routing from text rendering:

| Configuration | Bends | Manhattan route length | Proper crossings | Card hits / wire overlaps |
| --- | --- | --- | --- | --- |
| Original fixed-width layout | 42 | 6,000 | 4 | 0 / 0 |
| Measured-width policy and movable attachment points | 26 | 4,349 | 4 | 0 / 0 |
| With guarded detour cleanup | 22 | 4,091 | 4 | 0 / 0 |

The marked return loop changes from four bends to two. These are graph-specific
geometric results, not a guarantee that every bundle becomes smaller or bend-free.
Browser coverage separately checks real font measurement and wrapped paths.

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

The review on 29 November 2026 ran the maintained frontend test selection (299 TypeScript tests
and 39 development/production-serving tests), its four scoped TypeScript checks,
root `test:style`, `prettier:check`, and the Studio Server test-style guard. Local
test concurrency was limited to four without changing the selection. The focused
browser checks also cover the relationship switcher, current metadata/name refresh,
same-bundle grouping, publication/app contribution states, context-menu geometry
and bundle-submenu keyboard behavior. CI discovery includes 496 cases in 51 files;
this records selection coverage, not a claim that the full browser suite ran locally.

The dependency-scope fix was verified on 1 December 2026 with all 14 focused
connection-map tests, 19 publication tests, the publication TypeScript check, a
fresh production frontend build, and all three headless Project connections
journeys against that build using the CI preview configuration and unchanged
browser deadlines. The two shared
modal-sizing journeys also passed. The wide-map case verifies expansion on a
1920px viewport, clamping and scrolling at 1280px and 620px, and expansion again
after resizing. Documentation-link and test-style checks also passed. The
isolated preview exited normally after
the browser checks.

The subsequent 1 December UI review verified empty-space dragging in both axes,
release outside the map, project opening after dragging and recovery replacing
the map mid-drag. All three connection-map journeys passed, together with both
modal-sizing journeys and both relationship/status journeys (seven headless
checks). The 33 focused connection/publication tests and publication TypeScript
check also passed. These are local UI checks, not hosted CI or rollout evidence.

## Primary references

- [ELK Layered phases and configuration](https://eclipse.dev/elk/blog/posts/2025/25-08-21-layered.html)
- [Hierarchical greedy switching](https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-crossingMinimization-greedySwitchHierarchical-type.html)
- [Node placement strategies](https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-nodePlacement-strategy.html)
- [Movable port positions](https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-nodePlacement-networkSimplex-nodeFlexibility.html)
- [Search thoroughness](https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-thoroughness.html)
- [Edge merging semantics](https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-mergeEdges.html)
