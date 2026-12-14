import { useState, type FormEvent } from 'react';

export interface Signup {
  name: string;
  plan: string;
  newsletter: boolean;
}

export function SignupForm({ onSubmit, initialName = '', plans = ['free', 'pro', 'team'] }: {
  onSubmit: (value: Signup) => void;
  initialName?: string;
  plans?: string[];
}) {
  const [name, setName] = useState(initialName);
  const [newsletter, setNewsletter] = useState(false);
  const [plan, setPlan] = useState(plans[0] ?? '');
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) {
      setError('Name is required');
      return;
    }
    setError(null);
    onSubmit({ name: name.trim(), plan, newsletter });
  }

  return (
    <form onSubmit={handleSubmit} aria-label="Sign up">
      <label htmlFor="signup-name">Name</label>
      <input id="signup-name" value={name} onChange={(e) => setName(e.target.value.slice(0, 12))} />
      <span className="hint">{name.length + '/12'}</span>
      <label>
        <input type="checkbox" checked={newsletter} onChange={(e) => setNewsletter(e.target.checked)} />
        Send me the newsletter
      </label>
      <label htmlFor="signup-plan">Plan</label>
      <select id="signup-plan" value={plan} onChange={(e) => setPlan(e.target.value)}>
        {plans.map((p) => (
          <option key={p} value={p}>
            {p.toUpperCase()}
          </option>
        ))}
      </select>
      {error ? <p role="alert">{error}</p> : null}
      <button type="submit">Create account</button>
    </form>
  );
}
