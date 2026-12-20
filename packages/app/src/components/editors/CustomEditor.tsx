import { type CustomEditorDefinition, type ChartNode } from '@valerypopoff/rivet2-core';
import { type FC } from 'react';
import { type SharedEditorProps } from './SharedEditorProps';
import { match } from 'ts-pattern';
import { WorkflowEventFiltersEditor } from './WorkflowEventFiltersEditor';
import { CodeNodeAIAssistEditor } from './custom/CodeNodeAIAssistEditor';
import { ToolCallHandlersEditor } from './custom/ToolCallHandlersEditor';
import { ExtractRegexNodeAiAssistEditor } from './custom/ExtractRegexNodeAiAssistEditor';
import { ObjectNodeAiAssistEditor } from './custom/ObjectNodeAiAssistEditor';
import { GptFunctionNodeJsonSchemaAiAssistEditor } from './custom/GptFunctionJsonSchemaAiAssistEditor';
import { PromptNodeAiAssistEditor } from './custom/PromptNodeAiAssistEditor';
import { TextNodeAiAssistEditor } from './custom/TextNodeAiAssistEditor';
import { LLMChatV2ModelCatalogEditor } from './custom/LLMChatV2ModelCatalogEditor';
import { GetGlobalVariableSelectorEditor } from './custom/GetGlobalVariableSelectorEditor';
import { GetStoredValueSelectorEditor } from './custom/GetStoredValueSelectorEditor';
import { KnowledgeStoreSelectorEditor } from './custom/KnowledgeStoreSelectorEditor';
import { LLMChatV2ConfigurationEditor } from './custom/LLMChatV2ConfigurationEditor';
import { LLMChatV2CredentialNamesEditor } from './custom/LLMChatV2CredentialNamesEditor';
import { ClassifierCredentialNamesEditor } from './custom/ClassifierCredentialNamesEditor';
import { ClassifierModelEditor } from './custom/ClassifierModelEditor';
import { ClassifierScoreCriteriaEditor } from './custom/ClassifierScoreCriteriaEditor';
import { ClassifierChoiceCriteriaEditor } from './custom/ClassifierChoiceCriteriaEditor';
import { SubgraphTargetEditor } from './custom/SubgraphTargetEditor';
import { AIProfilePricingEditor } from './custom/AIProfilePricingEditor';

export const CustomEditor: FC<
  SharedEditorProps & {
    editor: CustomEditorDefinition<ChartNode>;
  }
> = ({ editor, ...props }) => {
  return match(editor.customEditorId)
    .with('WorkflowEventFilters', () => <WorkflowEventFiltersEditor {...props} />)
    .with('CodeNodeAIAssist', () => <CodeNodeAIAssistEditor {...props} editor={editor} />)
    .with('ToolCallHandlers', () => <ToolCallHandlersEditor {...props} editor={editor} />)
    .with('ExtractRegexNodeAiAssist', () => <ExtractRegexNodeAiAssistEditor {...props} editor={editor} />)
    .with('ObjectNodeAiAssist', () => <ObjectNodeAiAssistEditor {...props} editor={editor} />)
    .with('GptFunctionNodeJsonSchemaAiAssist', () => (
      <GptFunctionNodeJsonSchemaAiAssistEditor {...props} editor={editor} />
    ))
    .with('PromptNodeAiAssist', () => <PromptNodeAiAssistEditor {...props} editor={editor} />)
    .with('TextNodeAiAssist', () => <TextNodeAiAssistEditor {...props} editor={editor} />)
    .with('LLMChatV2Configuration', () => <LLMChatV2ConfigurationEditor {...props} editor={editor} />)
    .with('ClassifierConfiguration', () => <LLMChatV2ConfigurationEditor {...props} editor={editor} />)
    .with('LLMChatV2CredentialNames', () => <LLMChatV2CredentialNamesEditor {...props} editor={editor} />)
    .with('ClassifierCredentialNames', () => <ClassifierCredentialNamesEditor {...props} editor={editor} />)
    .with('ClassifierModel', () => <ClassifierModelEditor {...props} editor={editor} />)
    .with('AIProfilePricing', () => <AIProfilePricingEditor {...props} />)
    .with('ClassifierScoreCriteria', () => <ClassifierScoreCriteriaEditor {...props} editor={editor} />)
    .with('ClassifierChoiceCriteria', () => <ClassifierChoiceCriteriaEditor {...props} editor={editor} />)
    .with('SubgraphTarget', () => <SubgraphTargetEditor {...props} />)
    .with('LLMChatV2ModelCatalog', () => <LLMChatV2ModelCatalogEditor {...props} editor={editor} />)
    .with('GetGlobalVariableSelector', () => <GetGlobalVariableSelectorEditor {...props} editor={editor} />)
    .with('GetStoredValueSelector', () => <GetStoredValueSelectorEditor {...props} editor={editor} />)
    .with('KnowledgeStoreSelector', () => <KnowledgeStoreSelectorEditor {...props} editor={editor} />)
    .otherwise(() => null);
};
