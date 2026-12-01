// What every space's chunk hands the shell (shell.ts #views): the open
// workflow's heading copy, primary action and reason line, the dialogs its
// controls open, and the workflow, form and list rules the shell adopts with
// the first space that loads.
export { actionReason, selectPrimaryAction, workflowCopy } from "./workflow-actions";
export { confirmDialog, dialogCopy, dialogLauncher, dialogReturnTarget } from "./dialog-copy";
export { shellWorkflowStyles } from "./workflow-styles";
export { formControls } from "./form-controls";
export { listStyles } from "./list-styles";
