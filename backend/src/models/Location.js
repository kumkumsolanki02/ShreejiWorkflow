const mongoose = require('mongoose');

const locationPostSchema = new mongoose.Schema(
	{
		workName: { type: String, required: true, trim: true, maxlength: 120 },
		designations: {
			type: [{ type: String, trim: true, maxlength: 100 }],
			default: [],
			validate: {
				validator(value) {
					return Array.isArray(value) && value.length > 0 && value.length <= 100;
				},
				message: 'Each post needs between 1 and 100 designations.',
			},
		},
	},
	{ _id: false },
);

const locationSchema = new mongoose.Schema(
	{
		organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
		workName: { type: String, required: true, trim: true, maxlength: 500 },
		opNumber: { type: String, trim: true, maxlength: 50, default: '' },
		employeeId: { type: String, trim: true, maxlength: 50, default: '' },
		name: { type: String, required: true, trim: true, maxlength: 500 },
		address: { type: String, trim: true, maxlength: 500, default: '' },
		loaReference: { type: String, trim: true, maxlength: 200, default: '' },
		/** Denormalized display / legacy single value (comma-separated when multiple). */
		designation: { type: String, required: true, trim: true, maxlength: 500 },
		/** Flat list of all designations from posts — used for employee matching. */
		designations: {
			type: [{ type: String, trim: true, maxlength: 100 }],
			default: [],
		},
		/** Organization posts assigned to this site; designations come from the org posts. */
		posts: {
			type: [locationPostSchema],
			default: [],
		},
		status: { type: String, enum: ['active', 'disabled'], default: 'active' },
	},
	{ timestamps: true },
);

module.exports = mongoose.models.Location || mongoose.model('Location', locationSchema);
