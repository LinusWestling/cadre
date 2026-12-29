export function TranscriptStatus({
  loaded,
  error,
  starting,
}: {
  loaded: boolean;
  error: Error | null;
  starting?: string | undefined;
}) {
  const message = starting ? `Starting ${starting}…` : loaded ? 'No messages yet' : 'Loading messages…';
  return (
    <div className="t3 sm ag-center" role={error ? 'alert' : 'status'}>
      {error?.message || message}
    </div>
  );
}
