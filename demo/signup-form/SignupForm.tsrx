import { useState } from 'octane';

export interface Signup {
  name: string;
  plan: string;
  newsletter: boolean;
}

export function SignupForm({ onSubmit, initialName = '', plans = ['free', 'pro', 'team'] }: {
  onSubmit: (value: Signup) => void;
  initialName?: string;
  plans?: string[];
}) @{
  const [name, setName] = useState(initialName);
  const [newsletter, setNewsletter] = useState(false);
  const [plan, setPlan] = useState(plans[0] ?? '');
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(event: SubmitEvent) {
    event.preventDefault();
    if (!name.trim()) {
      setError('Name is required');
      return;
    }
    setError(null);
    onSubmit({ name: name.trim(), plan, newsletter });
  }

  <form onSubmit={handleSubmit} aria-label="Sign up">
    <label for="signup-name">Name</label>
    <input
      id="signup-name"
      value={name}
      onInput={(e) => setName(e.currentTarget.value.slice(0, 12))}
    />
    <span class="hint">{name.length + '/12'}</span>
    <label>
      <input type="checkbox" checked={newsletter} onChange={(e) => setNewsletter(e.currentTarget.checked)} />
      Send me the newsletter
    </label>
    <label for="signup-plan">Plan</label>
    <select id="signup-plan" value={plan} onChange={(e) => setPlan(e.currentTarget.value)}>
      @for (const p of plans; key p) {
        <option value={p}>{p.toUpperCase()}</option>
      }
    </select>
    @if (error) {
      <p role="alert">{error}</p>
    }
    <button type="submit">Create account</button>
  </form>
}
