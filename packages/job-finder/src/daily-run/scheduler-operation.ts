export function bindSchedulerOperation<Ports, Args extends unknown[], Result>(
  operation: (ports: Ports, ...args: Args) => Result,
  ports: () => Ports,
): (...args: Args) => Result {
  return (...args) => operation(ports(), ...args);
}
