import { ActionMenu, type MenuAction } from "../../../shared/tools/action-menu";

export function ProfileRemoveMenu({
  label,
  removeLabel = "Remove",
  pending,
  disabled,
  onRemove,
}: {
  label: string;
  removeLabel?: string;
  pending: boolean;
  disabled: boolean;
  onRemove: () => void;
}) {
  const remove: MenuAction = {
    label: removeLabel,
    destructive: true,
    onSelect: onRemove,
  };
  return (
    <ActionMenu
      label={label}
      disabled={disabled}
      pending={pending}
      actions={[remove]}
    />
  );
}
