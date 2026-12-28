export function windMs(value: number | null | undefined, unitCode: string): number | null {
  if (value == null) return null;
  switch (unitCode) {
    case "wmoUnit:m_s-1": return value;
    case "wmoUnit:km_h-1": return value / 3.6;
    case "wmoUnit:kn": return value * 0.5144444444444445;
    case "wmoUnit:mi_h-1": return value * 0.44704;
    default: throw new Error(`Unsupported wind unit: ${unitCode}`);
  }
}
