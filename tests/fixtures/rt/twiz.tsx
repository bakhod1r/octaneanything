import { useState } from 'react';
export function Wiz({ onFinish }: { onFinish?: (d: { name: string; plan: string }) => void }) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [plan, setPlan] = useState('free');
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);
  function next() {
    if (step === 0 && name.trim() === '') { setErr('Name is required'); return; }
    setErr('');
    if (step === 2) { setDone(true); onFinish?.({ name: name.trim(), plan }); return; }
    setStep(step + 1);
  }
  if (done) return <p role="status">Welcome, {name.trim()} ({plan})</p>;
  return (
    <div>
      <p>Step {step + 1} of 3</p>
      {step === 0 ? <label>Name <input value={name} onChange={(e) => setName(e.target.value)} /></label> : null}
      {step === 1 ? <label>Plan <select value={plan} onChange={(e) => setPlan(e.target.value)}><option value="free">free</option><option value="pro">pro</option></select></label> : null}
      {step === 2 ? <p>Confirm {name.trim()} on {plan}</p> : null}
      {err ? <p role="alert">{err}</p> : null}
      <button disabled={step === 0} onClick={() => { setErr(''); setStep(step - 1); }}>Back</button>
      <button onClick={next}>{step === 2 ? 'Finish' : 'Next'}</button>
    </div>
  );
}
