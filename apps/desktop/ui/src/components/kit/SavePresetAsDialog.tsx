import { useAppStore } from '../../stores/useAppStore';
import { PresetNameDialog } from './PresetNameDialog';

interface SavePresetAsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export const SavePresetAsDialog = ({ open, onOpenChange }: SavePresetAsDialogProps) => {
  const preset = useAppStore((state) => state.preset);
  const save = useAppStore((state) => state.save);
  const savePresetAs = useAppStore((state) => state.savePresetAs);

  return (
    <PresetNameDialog
      open={open}
      title="Save patch as"
      description="Save the current edit buffer under a new name. Existing patch names cannot be reused."
      initialName=""
      submitLabel="Save as"
      names={preset.names}
      disabled={save.saving}
      onOpenChange={onOpenChange}
      onSubmit={(name) => savePresetAs(name)}
    />
  );
};
