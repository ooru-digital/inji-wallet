import React from 'react';
import {Dialog} from '../../components/revamp/Page';
import {ShareIcon, WarningIcon} from '../../components/revamp/Icons';

/**
 * The sharing consent asked in a dialog, for shares that have no Share Request screen to ask it
 * on, and the confirmation before a request is declined (`isDecline`).
 */
export const VPShareOverlay: React.FC<VPShareOverlayProps> = props => (
  <Dialog
    isVisible={props.isVisible}
    tone={props.isDecline ? 'warn' : undefined}
    icon={colour =>
      props.isDecline ? (
        <WarningIcon color={colour} size={30} />
      ) : (
        <ShareIcon color={colour} size={30} />
      )
    }
    title={props.title}
    message={props.message}
    button={{
      title: props.primaryButtonText,
      onPress: props.primaryButtonEvent,
      testID: props.primaryButtonTestID,
      variant: props.isDecline ? 'danger' : 'primary',
    }}
    secondaryButton={{
      title: props.secondaryButtonText,
      onPress: props.secondaryButtonEvent,
      testID: props.secondaryButtonTestID,
    }}
    onRequestClose={props.onCancel}
    testID={props.titleTestID}
  />
);

export interface VPShareOverlayProps {
  isVisible: boolean;
  isDecline?: boolean;
  title: string;
  titleTestID: string;
  message: string;
  messageTestID: string;
  primaryButtonTestID: string;
  primaryButtonText: string;
  primaryButtonEvent: () => void;
  secondaryButtonTestID: string;
  secondaryButtonText: string;
  secondaryButtonEvent: () => void;
  onCancel: () => void;
}
