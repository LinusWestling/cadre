const labels = ['Project', 'Agents', 'Sharing'] as const;
export type SetupStep = 1 | 2 | 3;

export function SetupSteps({ step }: { step: SetupStep }) {
  return (
    <ol className="setup-steps" aria-label="Setup steps">
      {labels.map((label, index) => {
        const number = index + 1;
        return (
          <li
            key={label}
            aria-current={step === number ? 'step' : undefined}
            aria-label={label}
            data-complete={number < step}
          >
            <span aria-hidden="true">{number}</span>
          </li>
        );
      })}
    </ol>
  );
}
