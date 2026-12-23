import React, { useRef } from 'react';
import { IconButton, InputAdornment, TextField, Tooltip } from '@mui/material';
import type { TextFieldProps } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';

type Props = Omit<TextFieldProps, 'inputRef' | 'onChange' | 'select' | 'slotProps' | 'value' | 'variant'> & {
    value: string;
    /** Called for typed text and, with an empty value, for the clear button. */
    onChange: (event: { target: { value: string } }) => void;
    /** Tooltip of the clear button */
    clearLabel: string;
    slotProps?: Pick<NonNullable<TextFieldProps['slotProps']>, 'htmlInput'>;
};

/** Text field with a button (X) that empties it. */
export default function ClearableTextField({
    value,
    onChange,
    clearLabel,
    slotProps,
    ...props
}: Props): React.JSX.Element {
    const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
    // The button keeps its place while the field is empty, so that the field does not change its width while typing
    const visible = !!value && !props.disabled;

    return (
        <TextField
            {...props}
            value={value}
            onChange={onChange}
            inputRef={inputRef}
            slotProps={{
                ...slotProps,
                input: {
                    endAdornment: (
                        <InputAdornment
                            position="end"
                            sx={{
                                visibility: visible ? 'visible' : 'hidden',
                                // next to the first line of text
                                ...(props.multiline ? { alignSelf: 'flex-start', mt: '-3.5px' } : undefined),
                            }}
                        >
                            <Tooltip title={clearLabel}>
                                <IconButton
                                    size="small"
                                    edge="end"
                                    tabIndex={-1}
                                    aria-label={clearLabel}
                                    onMouseDown={event => event.preventDefault()}
                                    onClick={() => {
                                        onChange({ target: { value: '' } });
                                        inputRef.current?.focus();
                                    }}
                                >
                                    <CloseIcon fontSize="small" />
                                </IconButton>
                            </Tooltip>
                        </InputAdornment>
                    ),
                },
            }}
        />
    );
}
