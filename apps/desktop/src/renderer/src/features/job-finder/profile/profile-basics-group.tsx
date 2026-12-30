export function BasicsGroup(props: {
  children: React.ReactNode;
  title: string;
}) {
  return (
    <article className="grid gap-4 border-t border-(--surface-panel-border) pt-5 first:border-t-0 first:pt-0">
      <p className="text-base font-semibold text-(--text-headline)">
        {props.title}
      </p>
      {props.children}
    </article>
  );
}
