export function Btn({ variant = 'primary', ...rest }: { variant?: string } & Record<string, unknown>) @{
  <button class={'btn ' + variant} {...rest}>Press</button>
}
