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
  Toggle,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';
import {
  isRecord,
  isStorableDelayInput,
  MAX_DELAY_MS,
  mergeCheckFormPayload,
  parseCloudId,
  readPanelTarget,
  safeStringify,
  toErrorInfo,
} from '../core';

/**
 * The pull request panel of the recon's Bitbucket half, and the only surface
 * of this app. The Jira admin page that once shared a file with it is the site
 * half, in `../recon/src/frontend/index.tsx`: the two are separate Forge apps
 * and cannot import from each other.
 *
 * Every button prints the raw answer of what it called, or the error as text.
 */

/** The delays the sweep stores one after the other, to find where the check stops answering. */
const DELAY_SWEEP_MS = [5_000, 10_000, 15_000, 20_000, 24_000];

interface Inputs {
  workspace: string;
  repoSlug: string;
  prId: string;
  delayMs: string;
  issueId: string;
  cloudId: string;
}

const EMPTY_INPUTS: Inputs = {
  workspace: '',
  repoSlug: '',
  prId: '',
  delayMs: '0',
  issueId: '',
  cloudId: '',
};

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
  const [inputs, setInputs] = React.useState<Inputs>(EMPTY_INPUTS);
  const [block, setBlock] = React.useState(false);
  const [running, setRunning] = React.useState<string | null>(null);
  const [output, setOutput] = React.useState('Results appear here.');

  React.useEffect(() => {
    view
      .getContext()
      .then((context) => {
        // Prefill from whatever the context carries; a field it does not carry stays empty.
        const target = readPanelTarget(context);
        const cloudId = parseCloudId(isRecord(context) ? context.cloudId : undefined);
        setInputs((current) => ({
          ...current,
          workspace: target.workspace ?? '',
          repoSlug: target.repoSlug ?? '',
          prId: target.pullRequestId === undefined ? '' : String(target.pullRequestId),
          cloudId: cloudId ?? '',
        }));
      })
      // A context that cannot be read leaves the fields as they are. Nothing here throws.
      .catch(() => undefined);
  }, []);

  const report = (probe: string, outcome: Record<string, unknown>) =>
    setOutput(pretty({ probe, at: new Date().toISOString(), ...outcome }));

  /** Calls one resolver definition and prints exactly what came back. */
  const call = async (name: string, payload?: Record<string, unknown>): Promise<void> => {
    setRunning(name);
    try {
      const result = await invoke<unknown>(name, payload);
      report(name, { result });
    } catch (error) {
      report(name, { failed: toErrorInfo(error) });
    } finally {
      setRunning(null);
    }
  };

  const showContext = async (): Promise<void> => {
    setRunning('view.getContext');
    try {
      report('view.getContext', { result: await view.getContext() });
    } catch (error) {
      report('view.getContext', { failed: toErrorInfo(error) });
    } finally {
      setRunning(null);
    }
  };

  /** Stores one delay with the block switch. A delay the check could not honour is refused, and said so, before anything is stored. */
  const storeConfig = async (delayMsInput: string): Promise<void> => {
    if (!isStorableDelayInput(delayMsInput)) {
      report('setMergeCheckConfig', {
        failed: {
          name: 'InvalidInput',
          message: `Type the delay in milliseconds: a whole number from 0 to ${MAX_DELAY_MS}. Nothing was changed.`,
        },
      });
      return;
    }
    await call('setMergeCheckConfig', mergeCheckFormPayload(delayMsInput, block));
  };

  const onFieldChange = (id: keyof Inputs, value: string) => setInputs((current) => ({ ...current, [id]: value }));

  const isIdle = running === null;

  return (
    <Stack space="space.200">
      <Heading as="h3">Pranata recon</Heading>
      <Text>
        Day-0 probe for Pranata issue #1, Bitbucket half. Development workspaces only; nothing here is product code.
      </Text>

      <Stack space="space.100">
        <Heading as="h4">Panel context</Heading>
        <Text>What this panel receives. The fields below are prefilled from it when it carries them.</Text>
        <Button isDisabled={!isIdle} onClick={() => void showContext()}>
          Show panel context
        </Button>
      </Stack>

      <Stack space="space.100">
        <Heading as="h4">Merge check configuration</Heading>
        <Text>
          The check sleeps for the delay before answering, and blocks the merge while the switch is on.
        </Text>
        <Toggle
          id="block"
          label="Block the merge"
          isChecked={block}
          onChange={(event) => setBlock(event.target.checked === true)}
        />
        <Inline space="space.100" shouldWrap>
          <Text>Store a delay from the sweep, in ms:</Text>
          {DELAY_SWEEP_MS.map((step) => (
            <Button key={step} isDisabled={!isIdle} onClick={() => void storeConfig(String(step))}>
              Store {step}
            </Button>
          ))}
        </Inline>
        <Field
          id="delayMs"
          label={`Custom delay in ms (0 answers at once; at most ${MAX_DELAY_MS})`}
          value={inputs.delayMs}
          onChange={onFieldChange}
        />
        <Button isDisabled={!isIdle} onClick={() => void storeConfig(inputs.delayMs)}>
          Store custom delay
        </Button>
        <Button isDisabled={!isIdle} onClick={() => void call('getMergeCheckConfig')}>
          Show merge check configuration
        </Button>
      </Stack>

      <Stack space="space.100">
        <Heading as="h4">Captured pull request event</Heading>
        <Text>The newest pull request event the trigger stored. Create a pull request in this repository to capture one.</Text>
        <Button isDisabled={!isIdle} onClick={() => void call('getCapturedPrEvent')}>
          Show captured pull request event
        </Button>
      </Stack>

      <Stack space="space.100">
        <Heading as="h4">Read this pull request as the app</Heading>
        <Field id="workspace" label="Bitbucket workspace" value={inputs.workspace} onChange={onFieldChange} />
        <Field id="repoSlug" label="Bitbucket repository slug" value={inputs.repoSlug} onChange={onFieldChange} />
        <Field id="prId" label="Pull request id" value={inputs.prId} onChange={onFieldChange} />
        <Button
          isDisabled={!isIdle}
          onClick={() =>
            void call('readPullRequest', {
              workspace: inputs.workspace,
              repoSlug: inputs.repoSlug,
              prId: inputs.prId,
            })
          }
        >
          Read this pull request as the app
        </Button>
        <Text>
          The diff and the diffstat are recorded as the shape they arrive in. The endpoint is documented to redirect
          to a repository-level endpoint, so what comes back may be a list, a paginated object or a raw diff; the
          result says which it was, how many entries the list carries, which keys each entry carries, and — when the
          body is one page of a larger list — the numbers the envelope holds. The patch itself is not kept.
        </Text>
        <Button
          isDisabled={!isIdle}
          onClick={() =>
            void call('readPullRequestDiff', {
              workspace: inputs.workspace,
              repoSlug: inputs.repoSlug,
              prId: inputs.prId,
            })
          }
        >
          Read the pull request diff as the app
        </Button>
        <Button
          isDisabled={!isIdle}
          onClick={() =>
            void call('readPullRequestDiffstat', {
              workspace: inputs.workspace,
              repoSlug: inputs.repoSlug,
              prId: inputs.prId,
            })
          }
        >
          Read the pull request diffstat as the app
        </Button>
      </Stack>

      <Stack space="space.100">
        <Heading as="h4">Teamwork Graph</Heading>
        <Text>
          Both queries run as you. This app declares no Jira scope, so the direct query takes the numeric issue id
          rather than an issue key, and reports that it was not run when there is none.
        </Text>
        <Field
          id="issueId"
          label="Jira issue id, numeric, for example 10001 (optional; runs the direct query)"
          value={inputs.issueId}
          onChange={onFieldChange}
        />
        <Field
          id="cloudId"
          label="Jira site id (optional; the panel context carries a workspace id, not a site id)"
          value={inputs.cloudId}
          onChange={onFieldChange}
        />
        <Button
          isDisabled={!isIdle}
          onClick={() => void call('twgProbe', { issueId: inputs.issueId, cloudId: inputs.cloudId })}
        >
          Query Teamwork Graph as me
        </Button>
      </Stack>

      {running !== null && (
        <Inline space="space.100">
          <Spinner size="small" />
          <Text>Running {running}…</Text>
        </Inline>
      )}

      <CodeBlock language="json" shouldWrapLongLines text={output} />
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
