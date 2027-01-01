export function SetupSteps({ step }: { step: 'project' | 'agent' }) {
  return (
    <ol className="setup-steps" aria-label="Setup steps">
      <li
        aria-current={step === 'project' ? 'step' : undefined}
        aria-label={step === 'agent' ? 'Project complete' : 'Project'}
        data-complete={step === 'agent'}
      >
        <span aria-hidden="true">{step === 'agent' ? '✓' : '1'}</span>
      </li>
      <li aria-current={step === 'agent' ? 'step' : undefined} aria-label="Agents">
        <span aria-hidden="true">2</span>
      </li>
    </ol>
  );
}
