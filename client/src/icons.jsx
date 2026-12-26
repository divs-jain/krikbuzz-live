// Icons from Lucide (free, ISC licence), all with the same thin stroke.
// aria-hidden: the text next to each icon says what it means.
import { Radio, ChartNoAxesColumn, MessageCircle, CircleHelp, Mic, SendHorizontal, Check, Trophy, MessagesSquare, Sparkles } from 'lucide-react';

const thin = (Icon) => (props) => <Icon size={22} strokeWidth={1.75} aria-hidden="true" focusable="false" {...props} />;

export const LiveIcon = thin(Radio);
export const PredictIcon = thin(ChartNoAxesColumn);
export const ChatIcon = thin(MessageCircle);
export const AskIcon = thin(CircleHelp);
export const MicIcon = thin(Mic);
export const SendIcon = thin(SendHorizontal);
export const CheckIcon = thin(Check);
export const TrophyIcon = thin(Trophy);
export const ChatsIcon = thin(MessagesSquare);
export const SparkIcon = thin(Sparkles);
