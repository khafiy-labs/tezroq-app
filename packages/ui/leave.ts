import { useEffect } from "react";

type Question = () => Promise<boolean>;
let question: Question | undefined;

/**
 * Asks the open form before an action that closes it without a navigation, for
 * example a change of the store. False means that the employee stays.
 */
export function mayLeave() {
	return question ? question() : Promise.resolve(true);
}
/** The form gives its question while it has unsaved changes. */
export function useLeaveQuestion(ask: Question | undefined) {
	useEffect(() => {
		question = ask;
		return () => {
			question = undefined;
		};
	}, [ask]);
}
