import React from 'react';
import ForgeReconciler, {
  Button,
  CodeBlock,
  Heading,
  Inline,
  Label,
  Spinner,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';
import type { FullContext } from '@forge/bridge';
import {
  isUsableDelayInput,
  MAX_DELAY_MS,
  mergeCheckConfigPayload,
  safeStringify,
  toErrorInfo,
} from '../core';
import type { MergeCheckPreset } from '../core';

/** Must match the `key` of the Jira admin page in manifest.yml. */
const JIRA_ADMIN_PAGE_MODULE_KEY = 'recon-jira-admin-page';

interface Inputs {
  issueKey: string;
  repoFullName: string;
  prId: string;
  pageId: string;
  model: string;
  promptChars: string;
  delayMs: string;
}

const EMPTY_INPUTS: Inputs = {
  issueKey: '',
  repoFullName: '',
  prId: '',
  pageId: '',
  model: '',
  promptChars: '',
  delayMs: '',
};

interface Probe {
  key: string;
  label: string;
  /**
   * The LLM probe is defined only on the admin page's own resolver function in
   * manifest.yml, so the pull request panel cannot call it at all. Hiding the
   * button there as well is only for clarity.
   */
  adminOnly?: boolean;
  run: (inputs: Inputs, context: FullContext | null) => Promise<unknown>;
}

const PROBES: Probe[] = [
  {
    key: 'llmProbe',
    label: 'LLM probe: one chat() call',
    adminOnly: true,
    run: (inputs) => invoke<unknown>('llmProbe', { promptChars: inputs.promptChars, model: inputs.model }),
  },
  {
    key: 'crossProductProbe',
    label: 'Read Jira, Bitbucket and Confluence as the app',
    run: (inputs) =>
      invoke<unknown>('crossProductProbe', {
        issueKey: inputs.issueKey,
        repoFullName: inputs.repoFullName,
        prId: inputs.prId,
        pageId: inputs.pageId,
      }),
  },
  {
    key: 'twgProbe',
    label: 'Query Teamwork Graph as me',
    run: (inputs, context) => invoke<unknown>('twgProbe', { issueKey: inputs.issueKey, cloudId: context?.cloudId }),
  },
  {
    key: 'getCapturedPrEvent',
    label: 'Show newest pull request event',
    run: () => invoke<unknown>('getCapturedPrEvent'),
  },
  {
    key: 'getMergeCheckConfig',
    label: 'Show merge check configuration',
    run: () => invoke<unknown>('getMergeCheckConfig'),
  },
];

const MERGE_CHECK_PRESETS: { preset: MergeCheckPreset; label: string }[] = [
  { preset: 'pass', label: 'Merge check: pass at once' },
  { preset: 'block', label: 'Merge check: block' },
  { preset: 'delayed', label: 'Merge check: pass after the delay below' },
];

const pretty = (value: unknown): string => safeStringify(value, 2);

interface FieldProps {
  id: keyof Inputs;
  label: string;
  value: string;
  onChange: (id: keyof Inputs, value: string) => void;
}

const Field = ({ id, label, value, onChange }: FieldProps) => (
  <Stack space="space.100">
    <Label labelFor={id}>{label}</Label>
    <Textfield id={id} value={value} onChange={(event) => onChange(id, event.target.value)} />
  </Stack>
);

const App = () => {
  const [context, setContext] = React.useState<FullContext | null>(null);
  const [inputs, setInputs] = React.useState<Inputs>(EMPTY_INPUTS);
  const [running, setRunning] = React.useState<string | null>(null);
  const [output, setOutput] = React.useState('Results appear here.');

  React.useEffect(() => {
    view.getContext().then(setContext).catch(() => setContext(null));
  }, []);

  const isAdminPage = context?.moduleKey === JIRA_ADMIN_PAGE_MODULE_KEY;

  const report = (probe: string, outcome: Record<string, unknown>) =>
    setOutput(pretty({ probe, at: new Date().toISOString(), ...outcome }));

  const run = async (probe: Probe): Promise<void> => {
    setRunning(probe.key);
    try {
      const result = await probe.run(inputs, context);
      report(probe.key, { result });
    } catch (error) {
      report(probe.key, { failed: toErrorInfo(error) });
    } finally {
      setRunning(null);
    }
  };

  const applyPreset = async (choice: (typeof MERGE_CHECK_PRESETS)[number]): Promise<void> => {
    if (choice.preset === 'delayed' && !isUsableDelayInput(inputs.delayMs)) {
      report('setMergeCheckConfig', {
        failed: {
          name: 'InvalidInput',
          message: `Type the delay in milliseconds: a whole number from 1 to ${MAX_DELAY_MS}. Nothing was changed.`,
        },
      });
      return;
    }
    setRunning(choice.label);
    try {
      const result = await invoke<unknown>(
        'setMergeCheckConfig',
        mergeCheckConfigPayload(choice.preset, inputs.delayMs),
      );
      report('setMergeCheckConfig', { result });
    } catch (error) {
      report('setMergeCheckConfig', { failed: toErrorInfo(error) });
    } finally {
      setRunning(null);
    }
  };

  const onFieldChange = (id: keyof Inputs, value: string) => setInputs((current) => ({ ...current, [id]: value }));

  return (
    <Stack space="space.200">
      <Heading as="h3">Pranata recon</Heading>
      <Text>Day-0 probe for Pranata issue #1. Development sites only; nothing here is product code.</Text>

      <Stack space="space.100">
        <Field id="issueKey" label="Jira issue key, for example PROJ-1" value={inputs.issueKey} onChange={onFieldChange} />
        <Field id="repoFullName" label="Bitbucket workspace/repo-slug" value={inputs.repoFullName} onChange={onFieldChange} />
        <Field id="prId" label="Bitbucket pull request id" value={inputs.prId} onChange={onFieldChange} />
        <Field id="pageId" label="Confluence page id" value={inputs.pageId} onChange={onFieldChange} />
        <Field id="model" label="LLM probe: model id (blank uses the first active Haiku)" value={inputs.model} onChange={onFieldChange} />
        <Field id="promptChars" label="LLM probe: prompt size in characters (default 7000)" value={inputs.promptChars} onChange={onFieldChange} />
        <Field id="delayMs" label="Merge check: delay in milliseconds (at most 24000)" value={inputs.delayMs} onChange={onFieldChange} />
      </Stack>

      <Inline space="space.100" shouldWrap>
        {PROBES.filter((probe) => probe.adminOnly !== true || isAdminPage).map((probe) => (
          <Button
            key={probe.key}
            appearance={probe.adminOnly === true ? 'warning' : 'default'}
            isDisabled={running !== null}
            onClick={() => void run(probe)}
          >
            {probe.label}
          </Button>
        ))}
      </Inline>
      {isAdminPage && <Text>Each click of the LLM probe makes exactly one billable chat() call.</Text>}

      <Inline space="space.100" shouldWrap>
        {MERGE_CHECK_PRESETS.map((choice) => (
          <Button key={choice.label} isDisabled={running !== null} onClick={() => void applyPreset(choice)}>
            {choice.label}
          </Button>
        ))}
      </Inline>

      {running !== null && (
        <Inline space="space.100">
          <Spinner size="small" />
          <Text>Running {running}…</Text>
        </Inline>
      )}

      <CodeBlock language="json" shouldWrapLongLines text={output} />
      <CodeBlock language="json" shouldWrapLongLines text={pretty(context)} />
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
