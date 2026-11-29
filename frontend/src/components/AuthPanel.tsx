import { useState, type FormEvent } from 'react';
import { useGameStore } from '../state/gameStore';
import styles from './AuthPanel.module.css';

type AuthMode = 'login' | 'register';

function validateUsername(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length < 3 || trimmed.length > 24) {
    return 'El usuario debe tener entre 3 y 24 caracteres.';
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    return 'Solo letras, números, guion (-) y guion bajo (_).';
  }
  return null;
}

function validatePassword(raw: string): string | null {
  if (raw.length < 6 || raw.length > 128) {
    return 'La contraseña debe tener entre 6 y 128 caracteres.';
  }
  if (raw.trim().length === 0) {
    return 'La contraseña no puede quedar vacía ni solo con espacios.';
  }
  return null;
}

interface AuthAlertsProps {
  isConnected: boolean;
  registeredUsername: string | null;
  serverErrorMessage: string | null;
}

function AuthAlerts({
  isConnected,
  registeredUsername,
  serverErrorMessage,
}: AuthAlertsProps) {
  return (
    <>
      {!isConnected && (
        <div className="tactile-alert tactile-alert--warning">
          <span className="tactile-dot tactile-dot--warning" aria-hidden="true" />
          <span>Sin conexión con la mesa de juego.</span>
        </div>
      )}
      {registeredUsername && (
        <div className="tactile-alert tactile-alert--success">
          <span className="tactile-dot tactile-dot--success" aria-hidden="true" />
          <span>Cuenta creada para {registeredUsername}. Inicia sesión.</span>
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

interface AuthFieldProps {
  id: string;
  label: string;
  type: 'text' | 'password';
  autoComplete: string;
  value: string;
  error: string | null;
  onChange: (value: string) => void;
  onBlur: () => void;
}

function AuthField({
  id,
  label,
  type,
  autoComplete,
  value,
  error,
  onChange,
  onBlur,
}: AuthFieldProps) {
  const errorId = `${id}-error`;
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <input
        id={id}
        type={type}
        className={styles.input}
        autoComplete={autoComplete}
        value={value}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
      />
      {error && (
        <p id={errorId} className={styles.fieldError}>
          {error}
        </p>
      )}
    </div>
  );
}

export function AuthPanel() {
  const { state, sendEvent, clearError } = useGameStore();
  const [mode, setMode] = useState<AuthMode>('login');
  const [username, setUsername] = useState('');
  const [passwords, setPasswords] = useState<{ login: string; register: string }>({
    login: '',
    register: '',
  });
  const [touched, setTouched] = useState<{ username: boolean; password: boolean }>({
    username: false,
    password: false,
  });
  const [submittedRegisterUser, setSubmittedRegisterUser] = useState<string | null>(
    null,
  );

  const isJustRegistered =
    mode === 'register' &&
    state.registeredUsername !== null &&
    submittedRegisterUser !== null &&
    state.registeredUsername.toLowerCase() === submittedRegisterUser.toLowerCase();

  const activeMode: AuthMode = isJustRegistered ? 'login' : mode;
  const activePassword = passwords[activeMode];
  const isConnected = state.connectionStatus === 'connected';
  const usernameError = touched.username ? validateUsername(username) : null;
  const passwordError = touched.password ? validatePassword(activePassword) : null;

  const resetFeedback = (): void => {
    if (state.lastError) {
      clearError();
    }
  };

  const switchMode = (nextMode: AuthMode): void => {
    setMode(nextMode);
    setSubmittedRegisterUser(null);
    setTouched({ username: false, password: false });
    if (nextMode === 'register') {
      setPasswords((prev) => ({ ...prev, register: '' }));
    }
    resetFeedback();
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setTouched({ username: true, password: true });
    if (
      validateUsername(username) ||
      validatePassword(activePassword) ||
      !isConnected
    ) {
      return;
    }

    const trimmedUsername = username.trim();
    if (activeMode === 'register') {
      setSubmittedRegisterUser(trimmedUsername);
      sendEvent('auth.register', {
        username: trimmedUsername,
        password: activePassword,
      });
      return;
    }

    sendEvent('auth.login', {
      username: trimmedUsername,
      password: activePassword,
    });
  };

  return (
    <section
      className={`tactile-card ${styles.panel}`}
      aria-label="Acceso de jugador"
    >
      <div className={styles.tabs} role="tablist" aria-label="Modo de acceso">
        <button
          type="button"
          role="tab"
          aria-selected={activeMode === 'login'}
          className={styles.tab}
          onClick={() => switchMode('login')}
        >
          Iniciar sesión
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeMode === 'register'}
          className={styles.tab}
          onClick={() => switchMode('register')}
        >
          Crear cuenta
        </button>
      </div>

      <AuthAlerts
        isConnected={isConnected}
        registeredUsername={isJustRegistered ? state.registeredUsername : null}
        serverErrorMessage={state.lastError?.message ?? null}
      />

      <form className={styles.form} onSubmit={handleSubmit} noValidate>
        <AuthField
          id="auth-username"
          label="Usuario"
          type="text"
          autoComplete="username"
          value={username}
          error={usernameError}
          onChange={(value) => {
            setUsername(value);
            resetFeedback();
          }}
          onBlur={() => setTouched((prev) => ({ ...prev, username: true }))}
        />

        <AuthField
          id="auth-password"
          label="Contraseña"
          type="password"
          autoComplete={activeMode === 'login' ? 'current-password' : 'new-password'}
          value={activePassword}
          error={passwordError}
          onChange={(value) => {
            setPasswords((prev) => ({ ...prev, [activeMode]: value }));
            resetFeedback();
          }}
          onBlur={() => setTouched((prev) => ({ ...prev, password: true }))}
        />

        <button
          type="submit"
          disabled={!isConnected}
          className={`tactile-btn tactile-btn--primary ${styles.submit}`}
        >
          {activeMode === 'login' ? 'Entrar' : 'Crear cuenta'}
        </button>
      </form>
    </section>
  );
}
