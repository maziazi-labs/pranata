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
import { safeStringify, toErrorInfo } from '../core';

/**
 * The Jira admin page, and the only surface of this app. The pull request
 * panel that once shared this file is the Bitbucket half of the recon, in
 * `../recon-bitbucket/src/frontend/index.tsx`: the two are separate Forge apps
 * and cannot import from each other.
 */

interface Inputs {
  issueKey: string;
  pageId: string;
  model: string;
  promptChars: string;
}

const EMPTY_INPUTS: Inputs = {
  issueKey: '',
  pageId: '',
  model: '',
  promptChars: '',
};

interface Probe {
  key: string;
  label: string;
  /** True for the one probe that spends credits, so its button is marked and not pressed by accident. */
  spendsCredits?: boolean;
  run: (inputs: Inputs, context: FullContext | null) => Promise<unknown>;
}

const PROBES: Probe[] = [
  {
    key: 'llmProbe',
    label: 'LLM probe: one chat() call',
    spendsCredits: true,
    run: (inputs) => invoke<unknown>('llmProbe', { promptChars: inputs.promptChars, model: inputs.model }),
  },
  {
    key: 'crossProductProbe',
    label: 'Read Jira and Confluence as the app',
    run: (inputs) =>
      invoke<unknown>('crossProductProbe', {
        issueKey: inputs.issueKey,
        pageId: inputs.pageId,
      }),
  },
  {
    key: 'twgProbe',
    label: 'Query Teamwork Graph as me',
    run: (inputs, context) => invoke<unknown>('twgProbe', { issueKey: inputs.issueKey, cloudId: context?.cloudId }),
  },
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

  const onFieldChange = (id: keyof Inputs, value: string) => setInputs((current) => ({ ...current, [id]: value }));

  return (
    <Stack space="space.200">
      <Heading as="h3">Pranata recon</Heading>
      <Text>Day-0 probe for Pranata issue #1, site half. Development sites only; nothing here is product code.</Text>

      <Stack space="space.100">
        <Field id="issueKey" label="Jira issue key, for example PROJ-1" value={inputs.issueKey} onChange={onFieldChange} />
        <Field id="pageId" label="Confluence page id" value={inputs.pageId} onChange={onFieldChange} />
        <Field id="model" label="LLM probe: model id (blank uses the first active Haiku)" value={inputs.model} onChange={onFieldChange} />
        <Field id="promptChars" label="LLM probe: prompt size in characters (default 7000)" value={inputs.promptChars} onChange={onFieldChange} />
      </Stack>

      <Inline space="space.100" shouldWrap>
        {PROBES.map((probe) => (
          <Button
            key={probe.key}
            appearance={probe.spendsCredits === true ? 'warning' : 'default'}
            isDisabled={running !== null}
            onClick={() => void run(probe)}
          >
            {probe.label}
          </Button>
        ))}
      </Inline>
      <Text>Each click of the LLM probe makes exactly one billable chat() call.</Text>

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
