import { useState } from 'react';
import { useGameStore } from '../state/gameStore';
import styles from './AuthPanel.module.css';

type AuthMode = 'login' | 'register';

interface ModeFormState {
  username: string;
  password: string;
  confirmPassword: string;
  touchedUsername: boolean;
  touchedPassword: boolean;
  touchedConfirm: boolean;
}

function createEmptyModeState(): ModeFormState {
  return {
    username: '',
    password: '',
    confirmPassword: '',
    touchedUsername: false,
    touchedPassword: false,
    touchedConfirm: false,
  };
}

function clearFormErrors(form: ModeFormState): ModeFormState {
  return {
    ...form,
    touchedUsername: form.touchedUsername && form.username.length > 0,
    touchedPassword: form.touchedPassword && form.password.length > 0,
    touchedConfirm: form.touchedConfirm && form.confirmPassword.length > 0,
  };
}

function validateUsername(raw: string, mode: AuthMode): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return 'El usuario no puede quedar vacío.';
  }
  if (mode === 'register' && (trimmed.length < 3 || trimmed.length > 24)) {
    return 'El usuario debe tener entre 3 y 24 caracteres.';
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    return 'Solo letras, números, guion (-) y guion bajo (_).';
  }
  return null;
}

function validatePassword(raw: string, mode: AuthMode): string | null {
  if (raw.trim().length === 0) {
    return 'La contraseña no puede quedar vacía ni solo con espacios.';
  }
  if (mode === 'register' && (raw.length < 6 || raw.length > 128)) {
    return 'La contraseña debe tener entre 6 y 128 caracteres.';
  }
  return null;
}

function validateConfirmPassword(password: string, confirm: string): string | null {
  return confirm === password ? null : 'Las contraseñas no coinciden.';
}

function hasValidationErrors(mode: AuthMode, form: ModeFormState): boolean {
  if (
    validateUsername(form.username, mode) ||
    validatePassword(form.password, mode)
  ) {
    return true;
  }
  return (
    mode === 'register' &&
    validateConfirmPassword(form.password, form.confirmPassword) !== null
  );
}

function EyeIcon({ revealed }: { revealed: boolean }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
      {revealed && <line x1="3" y1="3" x2="21" y2="21" />}
    </svg>
  );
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
  onEnter: () => void;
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
  onEnter,
}: AuthFieldProps) {
  const [revealed, setRevealed] = useState(false);
  const isPassword = type === 'password';
  const inputType = isPassword && revealed ? 'text' : type;
  const errorId = `${id}-error`;
  const toggleLabel = `${revealed ? 'Ocultar' : 'Mostrar'} ${label.toLowerCase()}`;

  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <div className={styles.inputWrap}>
        <input
          id={id}
          type={inputType}
          className={
            isPassword ? `${styles.input} ${styles.inputWithToggle}` : styles.input
          }
          autoComplete={autoComplete}
          value={value}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onEnter();
            }
          }}
        />
        {isPassword && (
          <button
            type="button"
            tabIndex={-1}
            className={styles.toggleVisibility}
            aria-label={toggleLabel}
            aria-pressed={revealed}
            onClick={() => setRevealed((prev) => !prev)}
          >
            <EyeIcon revealed={revealed} />
          </button>
        )}
      </div>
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
  const regSeq = state.registrationSeq ?? 0;
  const [mode, setMode] = useState<AuthMode>('login');
  const [forms, setForms] = useState<Record<AuthMode, ModeFormState>>({
    login: createEmptyModeState(),
    register: createEmptyModeState(),
  });
  const [formEpochs, setFormEpochs] = useState<Record<AuthMode, number>>({
    login: regSeq,
    register: regSeq,
  });
  const [seenRegistrationSeq, setSeenRegistrationSeq] = useState(regSeq);

  const isJustRegistered = regSeq > (seenRegistrationSeq ?? 0);
  const activeMode: AuthMode = isJustRegistered ? 'login' : mode;
  const getModeForm = (target: AuthMode): ModeFormState =>
    formEpochs[target] === regSeq ? forms[target] : createEmptyModeState();
  const activeForm = getModeForm(activeMode);
  const isConnected = state.connectionStatus === 'connected';
  const usernameError = activeForm.touchedUsername
    ? validateUsername(activeForm.username, activeMode)
    : null;
  const passwordError = activeForm.touchedPassword
    ? validatePassword(activeForm.password, activeMode)
    : null;
  const confirmError =
    activeMode === 'register' && activeForm.touchedConfirm
      ? validateConfirmPassword(activeForm.password, activeForm.confirmPassword)
      : null;

  const resetFeedback = (): void => {
    if (state.lastError) {
      clearError();
    }
  };

  const updateActiveForm = (patch: Partial<ModeFormState>): void => {
    const base = getModeForm(activeMode);
    setForms((prev) => ({
      ...prev,
      [activeMode]: { ...base, ...patch },
    }));
    if (formEpochs[activeMode] !== regSeq) {
      setFormEpochs((prev) => ({ ...prev, [activeMode]: regSeq }));
    }
  };

  const switchMode = (nextMode: AuthMode): void => {
    if (nextMode === activeMode && !isJustRegistered) {
      return;
    }
    setMode(nextMode);
    setSeenRegistrationSeq(regSeq);
    setFormEpochs({ login: regSeq, register: regSeq });
    setForms({
      login: clearFormErrors(getModeForm('login')),
      register: clearFormErrors(getModeForm('register')),
    });
    resetFeedback();
  };

  const submitCredentials = (): void => {
    updateActiveForm({
      touchedUsername: true,
      touchedPassword: true,
      touchedConfirm: true,
    });
    if (!isConnected || hasValidationErrors(activeMode, activeForm)) {
      return;
    }

    const trimmedUsername = activeForm.username.trim();
    if (activeMode === 'register') {
      sendEvent('auth.register', {
        username: trimmedUsername,
        password: activeForm.password,
      });
      return;
    }

    if (isJustRegistered) {
      setMode('login');
      setSeenRegistrationSeq(regSeq);
    }
    sendEvent('auth.login', {
      username: trimmedUsername,
      password: activeForm.password,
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

      <form
        className={styles.form}
        onSubmit={(e) => e.preventDefault()}
        noValidate
      >
        <AuthField
          id={`auth-username-${activeMode}`}
          label="Usuario"
          type="text"
          autoComplete="username"
          value={activeForm.username}
          error={usernameError}
          onChange={(value) => {
            updateActiveForm({ username: value });
            resetFeedback();
          }}
          onBlur={() => updateActiveForm({ touchedUsername: true })}
          onEnter={submitCredentials}
        />

        <AuthField
          key={`auth-password-${activeMode}`}
          id={`auth-password-${activeMode}`}
          label="Contraseña"
          type="password"
          autoComplete={activeMode === 'login' ? 'current-password' : 'new-password'}
          value={activeForm.password}
          error={passwordError}
          onChange={(value) => {
            updateActiveForm({ password: value });
            resetFeedback();
          }}
          onBlur={() => updateActiveForm({ touchedPassword: true })}
          onEnter={submitCredentials}
        />

        {activeMode === 'register' && (
          <AuthField
            id="auth-confirm-password"
            label="Confirmar contraseña"
            type="password"
            autoComplete="new-password"
            value={activeForm.confirmPassword}
            error={confirmError}
            onChange={(value) => {
              updateActiveForm({ confirmPassword: value });
              resetFeedback();
            }}
            onBlur={() => updateActiveForm({ touchedConfirm: true })}
            onEnter={submitCredentials}
          />
        )}

        <button
          type="button"
          disabled={!isConnected}
          className={`tactile-btn tactile-btn--primary ${styles.submit}`}
          onClick={submitCredentials}
        >
          {activeMode === 'login' ? 'Entrar' : 'Crear cuenta'}
        </button>
      </form>
    </section>
  );
}
