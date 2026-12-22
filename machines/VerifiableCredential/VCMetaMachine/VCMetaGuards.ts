import {isSignedInResult} from '../../../shared/CloudBackupAndRestoreUtils';
import {VCMetadata} from '../../../shared/VCMetadata';

export const VCMetaGuards = () => {
  return {
    isSignedIn: (_context, event) =>
      (event.data as isSignedInResult).isSignedIn,
    isAnyVcTampered: context => {
      return context.tamperedVcs.length > 0;
    },
    /**
     * A card's update is saved by writing the whole in-memory card list. That list only stands
     * for the stored one once it has loaded and holds this card; otherwise (still loading, couldn't
     * be opened, or a card from another list) writing it would replace the stored list with a
     * shorter one and the missing cards would be gone for good (credflow-api#5900).
     */
    isUpdatedVcInMyVcs: (
      context: {myVcsMetadata: VCMetadata[]},
      event: {vcMetadata: VCMetadata},
    ) =>
      context.myVcsMetadata.some((vcMetadata: VCMetadata) =>
        vcMetadata.equals(event.vcMetadata),
      ),
  };
};
