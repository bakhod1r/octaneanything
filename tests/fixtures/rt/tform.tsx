import { useState } from 'react';
export function Form({ minName = 2, onSubmit }: { minName?: number; onSubmit?: (v: { name: string; email: string; age: number }) => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [age, setAge] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  function validate() {
    const e: Record<string, string> = {};
    if (name.trim().length < minName) e.name = 'Name needs ' + minName + '+ characters';
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) e.email = 'Enter a valid email';
    const a = Number(age);
    if (age === '' || !Number.isInteger(a) || a < 18 || a > 120) e.age = 'Age must be 18 to 120';
    return e;
  }
  return (
    <form noValidate onSubmit={(ev) => { ev.preventDefault(); const e = validate(); setErrors(e); if (Object.keys(e).length === 0) { setSaved(true); onSubmit?.({ name: name.trim(), email, age: Number(age) }); } else setSaved(false); }}>
      <label>Name <input value={name} onChange={(e) => setName(e.target.value)} aria-invalid={errors.name ? 'true' : 'false'} /></label>
      {errors.name ? <p role="alert">{errors.name}</p> : null}
      <label>Email <input value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={errors.email ? 'true' : 'false'} /></label>
      {errors.email ? <p role="alert">{errors.email}</p> : null}
      <label>Age <input value={age} onChange={(e) => setAge(e.target.value)} aria-invalid={errors.age ? 'true' : 'false'} /></label>
      {errors.age ? <p role="alert">{errors.age}</p> : null}
      <button type="submit">Save</button>
      {saved ? <p role="status">Saved</p> : null}
    </form>
  );
}
