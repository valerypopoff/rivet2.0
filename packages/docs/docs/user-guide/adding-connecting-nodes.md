---
title: Add and connect nodes
sidebar_label: Nodes and wires
---

## Adding nodes

Right-click empty canvas or press **Space**, type part of a node name and
select it. Click its gear to change settings. Look up a node's inputs and
outputs in the [Node Reference](/node-reference).

## Connecting nodes

Drag from an output on the right of one node to an input on the left of another.
A single output can feed several inputs. Each input accepts one wire.

- **Connect distant nodes.** Release a new wire on empty canvas, pan or zoom,
  then click the target input. Press **Esc** to cancel.
- **Move or disconnect a wire.** Drag from the connected input to a different
  port, or release it on empty canvas to disconnect.
- **Route around a node.** Hover over a wire and click the circle. Drag the bend
  where you want it. Double-click the bend to remove it. Bends only affect layout.
- **Change the order.** On nodes with numbered ports, right-click and choose
  **Rearrange inputs** or **Rearrange inputs/outputs**. Drag the labels.
  Reordering changes which values arrive first on nodes such as **Join** or **Coalesce**.

## Moving nodes

Drag a title bar. **Shift**-click other titles or **Shift**-drag a selection box
to move several nodes and wire bends together. Hold **Ctrl** or **Cmd** while
dragging a Comment to move the nodes fully enclosed by it.

Select nodes and press **Delete** (or **Backspace** on a Mac), or right-click
and choose **Delete**.

## Reusing nodes with the Node library

Use a library node when several places need the same settings. For example,
change one prompt and update every graph that links to it.

1. Open **Node library** in the graph tree. Add and configure the source node.
2. Return to a graph, open the add menu and select the source under **Library**.
3. Connect the linked node as usual. Double-click it or click its link icon
   to edit the source. Changes affect every link.

Links share configuration. Each link has its own wires and executes separately,
so two links to one HTTP Call can send two requests. The library itself cannot
run or contain wires. For a reusable sequence of nodes, [create a subgraph](./subgraphs.md).
