# Bundle connection layout

The map uses `elkjs` 0.12.2 with ELK Layered, compound bundle/external groups,
top-to-bottom flow, and orthogonal routes. It preserves the accepted Saved latest
reference graph; layout choices never remove edges, change membership or claim
that a publication uses the current saved dependency.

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

## Regression ownership

`tests/bundle-project-connections.test.ts` checks grouping and every retained edge,
cycles within and across clusters, isolated nodes, non-overlapping cards and
orthogonal routes outside unrelated cards. A dense fixture compares the selected
refinement with the previous configuration, checking shorter routes without
additional proper crossings.

`playwright-observe/bundle-project-connections.spec.ts` verifies real worker loading,
retry after a worker-load failure, worker termination on close, focus return, project
opening, the shared modal theme/backdrop, and fixed-size arrowheads during hover.
It also checks tooltip removal and full wrapped external paths within card bounds,
including Cyrillic/CJK path text and a two-line project name.
The incomplete-metadata warning remains visible independently of layout success.

The review on 29 November 2026 ran the maintained frontend test selection (299 TypeScript tests
and 39 development/production-serving tests), its four scoped TypeScript checks,
root `test:style`, `prettier:check`, and the Studio Server test-style guard. Local
test concurrency was limited to four without changing the selection. The focused
browser checks also cover the relationship switcher, current metadata/name refresh,
same-bundle grouping, publication/app contribution states, context-menu geometry
and bundle-submenu keyboard behavior. CI discovery includes 496 cases in 51 files;
this records selection coverage, not a claim that the full browser suite ran locally.

## Primary references

- [ELK Layered phases and configuration](https://eclipse.dev/elk/blog/posts/2025/25-08-21-layered.html)
- [Hierarchical greedy switching](https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-crossingMinimization-greedySwitchHierarchical-type.html)
- [Node placement strategies](https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-nodePlacement-strategy.html)
- [Search thoroughness](https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-thoroughness.html)
- [Edge merging semantics](https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-mergeEdges.html)
