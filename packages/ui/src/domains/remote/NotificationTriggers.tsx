const TRIGGERS = [
  {
    title: 'Work finishes',
    description: 'A top-level session and everything it started are done.',
  },
  {
    title: 'An approval is needed',
    description:
      'Any session asks for permission, including starting a sub-agent. Questions also send an alert.',
  },
];

export function NotificationTriggers({ rows = false }: { rows?: boolean }) {
  if (rows)
    return TRIGGERS.map(({ title, description }) => (
      <div className="settings-row" key={title}>
        <span className="stack grow">
          <b>{title}</b>
          <span className="t3 xs">{description}</span>
        </span>
      </div>
    ));
  return (
    <ul className="notification-triggers t2 sm">
      <li>Permission needed</li>
      <li>Questions</li>
      <li>Completed</li>
    </ul>
  );
}
