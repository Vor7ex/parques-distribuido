interface ConnectionAlertsProps {
  isConnected: boolean;
  serverErrorMessage: string | null;
}

export function ConnectionAlerts({
  isConnected,
  serverErrorMessage,
}: ConnectionAlertsProps) {
  return (
    <>
      {!isConnected && (
        <div className="tactile-alert tactile-alert--warning">
          <span className="tactile-dot tactile-dot--warning" aria-hidden="true" />
          <span>Sin conexión con la mesa de juego.</span>
        </div>
      )}
      {serverErrorMessage && (
        <div role="alert" className="tactile-alert tactile-alert--danger">
          <span className="tactile-dot tactile-dot--danger" aria-hidden="true" />
          <span>{serverErrorMessage}</span>
        </div>
      )}
    </>
  );
}
