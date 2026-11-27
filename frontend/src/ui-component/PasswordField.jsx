import { useState } from 'react';

import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import TextField from '@mui/material/TextField';
import { IconEye, IconEyeOff } from '@tabler/icons-react';

/** TextField for passwords with a show / hide (eye) toggle. Accepts every TextField prop. */
export default function PasswordField({ InputProps, ...props }) {
    const [visible, setVisible] = useState(false);

    return (
        <TextField
            {...props}
            type={visible ? 'text' : 'password'}
            InputProps={{
                ...InputProps,
                endAdornment: (
                    <InputAdornment position="end">
                        <IconButton
                            edge="end"
                            aria-label={visible ? 'Hide password' : 'Show password'}
                            onClick={() => setVisible((current) => !current)}
                            onMouseDown={(event) => event.preventDefault()}
                        >
                            {visible ? <IconEye size={20} /> : <IconEyeOff size={20} />}
                        </IconButton>
                    </InputAdornment>
                )
            }}
        />
    );
}