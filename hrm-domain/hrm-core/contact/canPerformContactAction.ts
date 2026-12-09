/**
 * Copyright (C) 2021-2023 Technology Matters
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see https://www.gnu.org/licenses/.
 */

import asyncHandler from '../async-handler';
import { Contact, getContactById, PatchPayload } from './contactService';
import { actionsMaps } from '../permissions';
import { getClient } from '@tech-matters/twilio-client';
import { isTwilioTaskTransferTarget } from '@tech-matters/twilio-client';
import createError from 'http-errors';
import { getCase } from '../case/caseService';
import type { ActionsForTK } from '../permissions/actions';
import { isOriginalTwilioTaskTransferTarget } from '@tech-matters/twilio-client/src/isTwilioTaskTransferTarget';

const permitIfAdditionalValidationPasses = async (
  req: any,
  contact: Contact,
  additionalValidation: (contact: Contact, req: any) => Promise<boolean>,
  action: string,
) => {
  if (await additionalValidation(contact, req)) {
    console.debug(
      `[Permission - PERMITTED] User ${req.user.workerSid} is permitted to perform ${action} on contact ${contact.accountSid}/${contact.id}`,
    );
    req.permit();
  } else {
    console.debug(
      `[Permission - BLOCKED] User ${req.user.workerSid} is not permitted to perform ${action} on contact ${contact.accountSid}/${contact.id} - additional validation failure`,
    );
    req.block();
  }
};

const canPerformActionOnContact = (
  action: ActionsForTK<'contact'>,
  additionalValidation: (contact: Contact, req: any) => Promise<boolean> = () =>
    Promise.resolve(true),
) => {
  return asyncHandler(async (req, res, next) => {
    if (!req.isPermitted()) {
      const { hrmAccountId, user, can, body } = req;
      const { contactId } = req.params;

      try {
        const contactObj = await getContactById(hrmAccountId, contactId, req);
        if (!contactObj) {
          // This is a dirty hack that relies on the catch block in the try/catch below to return a 404
          throw new Error('contact not found');
        }
        req.permissionCheckContact = contactObj;

        // If there is no finalized date, then the contact is a draft and can always be edited by the worker who created it or the one who owns it.
        // Should we remove the hardcoded checks now we have the EDIT_INPROGRESS_CONTACT permission? Without these hardcoded allows, an incorrect permission config could break Aselo
        // Offline contacts potentially need to be edited by a creator that won't own them.
        // Transferred tasks need to be edited by an owner that didn't create them.
        if (
          !contactObj.finalizedAt &&
          action === actionsMaps.contact.EDIT_CONTACT &&
          (contactObj.createdBy === user.workerSid ||
            contactObj.twilioWorkerId === user.workerSid)
        ) {
          console.debug(
            `[Permission - PENDING] User ${user.workerSid} is permitted to edit in progress contact ${hrmAccountId}/${contactId} by hardcoded permissions but additional rules need to be checked`,
          );
          await permitIfAdditionalValidationPasses(
            req,
            contactObj,
            additionalValidation,
            action,
          );
          next();
          return;
        }

        let actionToCheck = action;
        if (!contactObj.finalizedAt && action === actionsMaps.contact.EDIT_CONTACT) {
          actionToCheck = actionsMaps.contact.EDIT_INPROGRESS_CONTACT;
        }

        if (can(user, actionToCheck, contactObj)) {
          console.debug(
            `[Permission - PENDING] User ${user.workerSid} is permitted to perform ${actionToCheck} on contact ${hrmAccountId}/${contactId} because they passed the permission rules check but additional rules need to be checked`,
          );
          await permitIfAdditionalValidationPasses(
            req,
            contactObj,
            additionalValidation,
            action,
          );
          next();
          return;
        }

        // EDIT_CONTACT and VIEW_CONTACT are permitted by the target of the contact until the task and owner are updated in the DB
        if (
          (
            [
              actionsMaps.contact.VIEW_CONTACT,
              actionsMaps.contact.EDIT_CONTACT,
            ] as ActionsForTK<'contact'>[]
          ).includes(action)
        ) {
          const accountSid = user.accountSid;
          const twilioClient = await getClient({
            accountSid,
          });
          const isTransferTarget =
            (await action) === actionsMaps.contact.EDIT_CONTACT
              ? isTwilioTaskTransferTarget(
                  twilioClient,
                  body?.taskId,
                  contactObj.taskId,
                  user.workerSid,
                )
              : isOriginalTwilioTaskTransferTarget(
                  twilioClient,
                  contactObj.taskId,
                  user.workerSid,
                );
          if (isTransferTarget) {
            console.debug(
              `[Permission - PENDING] User ${user.workerSid} is permitted to perform ${actionToCheck} on contact ${hrmAccountId}/${contactId} because they are the target of a transfer but additional rules need to be checked`,
            );
            await permitIfAdditionalValidationPasses(
              req,
              contactObj,
              additionalValidation,
              action,
            );
            next();
            return;
          }
        }
        console.debug(
          `[Permission - BLOCKED] User ${req.user.workerSid} is not permitted to perform ${action} on contact ${contactObj.accountSid}/${contactObj.id} - failed all permission checks`,
        );
        if (action === actionsMaps.contact.VIEW_CONTACT) {
          throw new Error('contact not found');
        } else {
          req.block();
        }
      } catch (err) {
        if (err instanceof Error && err.message.toLowerCase().includes('not found')) {
          throw createError(404);
        } else {
          console.error('Failed to permit contact editing', err);
          throw createError(500);
        }
      }
    }
    next();
  });
};
const checkFinalizedContactEditsOnlyChangeForm = async (
  contact: Contact,
  { body }: any,
): Promise<boolean> => {
  if (!contact.finalizedAt) return true;
  const updatedProps = Object.keys(body ?? {}) as (keyof PatchPayload)[];
  return updatedProps.every(prop => prop === 'rawJson' || prop === 'referrals');
};

export const canPerformEditContactAction = canPerformActionOnContact(
  actionsMaps.contact.EDIT_CONTACT,
  checkFinalizedContactEditsOnlyChangeForm,
);

export const canPerformViewContactAction = canPerformActionOnContact(
  actionsMaps.contact.VIEW_CONTACT,
);

const canRemoveFromCase = async (
  originalCaseId: string,
  { can, user, hrmAccountId },
): Promise<boolean> => {
  if (originalCaseId) {
    const originalCaseObj = await getCase(originalCaseId, hrmAccountId, {
      user,
    });
    if (!originalCaseObj) return true; // Allow to disconnect from non existent case I guess
    return can(user, actionsMaps.case.UPDATE_CASE_CONTACTS, originalCaseObj);
  }
  return true;
};

const canConnectContact = canPerformActionOnContact(
  actionsMaps.contact.ADD_CONTACT_TO_CASE,
  async (
    { caseId: originalCaseId }: Contact,
    { can, user, hrmAccountId, body: { caseId: targetCaseId } },
  ) => {
    if (
      !(await canRemoveFromCase(originalCaseId, {
        can,
        user,
        hrmAccountId,
      }))
    ) {
      return false;
    }
    const targetCaseObj = await getCase(targetCaseId, hrmAccountId, {
      user,
    });
    if (!targetCaseObj) throw createError(404);
    return can(user, actionsMaps.case.UPDATE_CASE_CONTACTS, targetCaseObj);
  },
);

export const canDisconnectContact = canPerformActionOnContact(
  actionsMaps.contact.REMOVE_CONTACT_FROM_CASE,
  async ({ caseId }: Contact, req) => canRemoveFromCase(caseId, req),
);

// TODO: Remove when we start disallowing disconnecting contacts via the connect endpoint
export const canChangeContactConnection = async (req, res, next) => {
  if (req.body.caseId) {
    return canConnectContact(req, res, next);
  } else {
    return canDisconnectContact(req, res, next);
  }
};
