import { useEffect } from "react";

type Question = () => Promise<boolean>;
const questions = new Set<Question>();

/**
 * Asks the open forms before an action that closes them without a navigation,
 * for example a change of the store. False means that the employee stays.
 */
export async function mayLeave() {
	for (const ask of [...questions]) if (!(await ask())) return false;
	return true;
}
/** The form gives its question while it has unsaved changes. */
export function useLeaveQuestion(ask: Question | undefined) {
	useEffect(() => {
		if (!ask) return;
		questions.add(ask);
		return () => {
			questions.delete(ask);
		};
	}, [ask]);
}
