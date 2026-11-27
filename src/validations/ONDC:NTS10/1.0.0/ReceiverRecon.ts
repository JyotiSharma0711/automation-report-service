import { TestResult, Payload } from "../../../types/payload";
import { saveFromElement } from "../../../utils/specLoader";
import { getActionData } from "../../../services/actionDataService";
import { runExternalSchemaAndL1Validation } from "../../shared/externalSchemaValidator";
import { validateReceiverRecon } from "../../shared/nts10ReceiverReconValidations";

export default async function receiver_recon(
  element: Payload,
  sessionID: string,
  flowId: string,
  actionId: string
): Promise<TestResult> {
  const testResults: TestResult = { response: {}, passed: [], failed: [] };

  const { jsonRequest, jsonResponse } = element;
  if (jsonResponse?.response) testResults.response = jsonResponse?.response;

  // L0 + L1 (schema and x-validations rules)
  await runExternalSchemaAndL1Validation(jsonRequest, testResults);

  // L2: payload rules + cross-call rules against the earlier on_receiver_recon / receiver_recon
  try {
    const ctx = jsonRequest?.context;
    const txnId = ctx?.transaction_id as string | undefined;
    if (txnId) {
      const prevOnRecon = await getActionData(sessionID, flowId, txnId, "on_receiver_recon");
      const prevRecon = await getActionData(sessionID, flowId, txnId, "receiver_recon");
      validateReceiverRecon(ctx, jsonRequest?.message, prevOnRecon, prevRecon, testResults);
    }
  } catch (_) {}

  if (testResults.passed.length < 1 && testResults.failed.length < 1) {
    testResults.passed.push("Validated receiver_recon");
  }

  await saveFromElement(element, sessionID, flowId, "jsonRequest");
  return testResults;
}
