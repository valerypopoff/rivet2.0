import type { Opaque } from 'type-fest';
import type { DataType } from './DataValue.js';

/** Unique in a NodeGraph. */
export type NodeId = Opaque<string, 'NodeId'>;

/** Unique within the inputs of a single node */
export type PortId = Opaque<string, 'PortId'>;

/** Base interface for a node in a NodeGraph. All nodes will have this data.*/
export interface NodeBase {
  /** The type of the node. See Nodes['type']. */
  type: string;

  /** The unique identifier of the node. Unique within a NodeGraph. */
  id: NodeId;

  /** The title of the node. Displayed in the graph. */
  title: string;

  /** A user description/notes for the node */
  description?: string;

  isSplitRun?: boolean;

  /** When splitting, should the executions be ran sequentially instead of in parallel? */
  isSplitSequential?: boolean;

  splitRunMax?: number;

  /** Maximum concurrent item executions for parallel split runs. */
  splitRunConcurrency?: number;

  /** The visual data of the node, including its position. Visual data does not affect its processing. */
  visualData: {
    /** The x-coordinate of the node's position. */
    x: number;

    /** The y-coordinate of the node's position. */
    y: number;

    width?: number;

    /** Presentation order of Data Bus channels; port identities and execution are unchanged. */
    dataBusChannelOrder?: number[];

    /** The accent color of the node in the UI. */
    color?: {
      border: string;
      bg: string;
    };

    /** The z-index, the last grabbed node is on top of all others. */
    zIndex?: number;
  };

  /** The data associated with the node. Typed when using `Nodes` or a subtype. */
  data: unknown;

  /** Alternative sets of data for the node. */
  variants?: ChartNodeVariant<unknown>[];

  /** If true, the node is disabled and effectively "not ran" */
  disabled?: boolean;

  /** If true, the node exposes an `if` port that lets it run conditionally. */
  isConditional?: boolean;
}

/** Base type for a typed node. */
export type ChartNode<Type extends string = string, Data = unknown> = NodeBase & {
  /** The type of the node. */
  type: Type;

  /** The data associated with the node. */
  data: Data;

  /** Alternative sets of data for the node. */
  variants?: ChartNodeVariant<Data>[];
};

export type ChartNodeVariant<Data = unknown> = {
  id: string;
  data: Data;
};

/** Represents an input definition of a node. */
export type NodeInputDefinition = {
  /** The unique identifier of the input. Unique within a single node only. */
  id: PortId;

  /** The title of the input. Shows in the UI. */
  title: string;

  /** Whether the input is required. If it is required, there is no default value, and the node cannot process if this input is not connected. */
  required?: boolean;

  /** The data type of the input. */
  dataType: DataType | Readonly<DataType[]>;

  /** Other data associated with the input. Typed in subtypes. */
  data?: unknown;

  /** The default value of the input, if it is not connected to an output. */
  defaultValue?: unknown;

  /** User-facing description of the port. */
  description?: string;

  /** Will the input value attempt to be coerced into the desired type? */
  coerced?: boolean;

  /**
   * Whether an array on this port participates in a node's Many-runs fan-out.
   * Most inputs retain the default `split`; configuration collections such as
   * an LLM Profile fallback chain can opt into `preserve-array`.
   */
  splitRunBehavior?: 'split' | 'preserve-array';
};

/** Use effective connections after Data Bus compilation when checking execution readiness. */
export function findMissingRequiredInputs(
  inputs: readonly NodeInputDefinition[],
  isConnected: (portId: PortId) => boolean,
): NodeInputDefinition[] {
  return inputs.filter((input) => input.required && !isConnected(input.id));
}

/** Represents an output definition of a node. */
export type NodeOutputDefinition = {
  /** The unique identifier of the output. Unique within a single node. */
  id: PortId;

  /** The title of the output. Shown in the UI. */
  title: string;

  /** The data type of the output. */
  dataType: DataType | Readonly<DataType[]>;

  /** The data associated with the output. */
  data?: unknown;

  /** The default value of the output. Some outputs just have a fixed value. */
  defaultValue?: unknown;

  /** User-facing description of the port. */
  description?: string;
};

/** Represents a connection between two nodes. */
export type NodeConnection = {
  /** The unique identifier of the output node. */
  outputNodeId: NodeId;

  /** The unique identifier of the input node. */
  inputNodeId: NodeId;

  /** The unique identifier of the output. */
  outputId: PortId;

  /** The unique identifier of the input. */
  inputId: PortId;

  /** Optional visual-only bend point for manually routing the connection on the canvas. */
  bendPoint?: {
    x: number;
    y: number;
  };
};

export const IF_PORT: NodeInputDefinition = {
  id: `$if` as PortId,
  title: 'if',
  dataType: 'boolean',
  coerced: true,
  description: 'Only run the node if this condition is true',
  defaultValue: 'false',
};

export function isBuiltInInputDefinition(input: NodeInputDefinition): boolean {
  return input.id === IF_PORT.id;
}
